// MOSS's desktop app, the main process (spec §3.1, §5.5, §5.8; plan §4 E, M1): the windows, the menu-bar or tray
// icon, the app's side of the always-on pair with the daemon, the protocol client, and the plugin runtime that loads
// the shell's UI halves into layers.
//
// The app runs in the menu bar (the tray) with no window until the user opens one. A start by the user opens the main
// window; a start by the daemon or at login doesn't. Closing a window only closes it; Quit stops both halves.
//
// A headless run (`--moss-headless`, the smoke run, the tests) never shows a window, a Dock icon or a tray icon and
// never takes the focus: on macOS the app is an accessory from its first line, and everything it writes stays in its
// temporary home.
import { SurfaceSwitches, type SwitchView } from "./surface-switches";
import { setupProgress } from "@waifucave/moss-app-release/setup-progress";
import { engineGone } from "@waifucave/moss-app-release/engine-gone";
import { engineRoomMissing, roomText, startRoomMissing } from "@waifucave/moss-app-release/room";
import { existsSync, mkdirSync, readFileSync, rmSync, watchFile, writeFileSync } from "node:fs";
import { homedir, hostname, release as osRelease, userInfo } from "node:os";
import { randomUUID } from "node:crypto";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { moveNotificationSettings, notifierOf } from "./notification-settings";
import { themeSourceOf } from "./theme-source";
import { buttonsRoom, leastSize, rectInWindow, TEXT_FACTOR, TEXT_FACTOR_NOW, TEXT_FACTOR_TAKEN, TEXT_FACTORS, TEXT_SIZE_PLUGIN, textSizeIn, trafficLights, type TextSize } from "./text-size";
import { isCardFrame, schemeOf, tellCardPages } from "./sealed-scheme";
import { readThenShow, showable } from "./card-window";
import { captureOne, captureWindows, surfaceName as captureName, type CaptureDeps, type WindowLike } from "./capture";
import { openWindow, OPEN_TARGETS } from "./open";
import { RENDER_CONSOLE_MAX, RenderQueue, renderPlace, type RenderConsoleLine, type RenderHandle } from "./render";
import type { ShellState } from "@waifucave/moss-plugin-sdk";
import { pluginIconFile } from "./ui/plugin-icon";
import { app, BrowserWindow, globalShortcut, ipcMain, Menu, webContents, Notification, clipboard, dialog, nativeImage, nativeTheme, powerMonitor, safeStorage, screen, session, shell, systemPreferences, webFrameMain, type Input, type MenuItemConstructorOptions } from "electron";
import { deviceZoneReporter, APP_METHODS, AtWorkChangedEvent, COMPUTERS_METHODS, ScreenUseChangedEvent, type ScreenUse, type AtWork, BROWSER_METHODS, TabChangedEvent, TabClosedEvent, TabView, PLUGINS_METHODS, MOSS_PROTOCOL_VERSION, CORE_EVENT_NOTIFICATION, ReleaseChangedEvent, CardPlacedEvent, CardRequestedEvent, CardResolvedEvent, PairStatus, PRESENCE_REFRESH_MS, SURFACES_METHODS, UiSettings, LeaseView, LeaseChangedEvent, SettingsChangedEvent, UiSettingsChangedEvent, pairJoinNotice, type CardPlacement, UnlockEntries, type UnlockAbout } from "@waifucave/moss-protocol";
import { systemAccentFromOs } from "@waifucave/moss-plugin-sdk";
import { testBrowserNames } from "./browser/test-names";
import { BROWSER_ASSETS, createBrowserHost, isBrowserContents, type BrowserHost } from "./browser/index";
import { refusedLaunchSwitches, TEST_BUILD_MARKER } from "./debug-guard";
import { testBuildAppRefusal } from "./test-build";
import { housingFor, loadScreens } from "./housing";
import { buttonAt, inWindow, MISS_BOUND_MS, MissWatch, type Box } from "./sealed-miss";
import { x11FullScreen } from "./x11-full-screen";
import { coverAdvice, coverName, drawnAt, isOurProgram, loadWindowList, pressCoverRead, windowIdOfMediaSource, type WindowList } from "./overlap";
import { HANG_COMPOSITOR_MS, HANG_PING_MS, HangWatch, hangVerdict, type PingResult } from "./hang";
import { appIdentity, daemonHome, parseLaunchArgs, resolveAppProfile, SMOKE_PREFIX, UI_PARTITION } from "./identity";
import { adoptHomeEngine, afterAdopt, cliLauncher, engineResetCommand, installEngineCopy, locateDaemonBinary, engineAnswered, prepareHomeEngine, preparedNoLoginUnit, startEngineThroughOs, TakeOnce, type AutostartStatus, type LoginResult } from "./pair/login";
import { appRelease, BRING_ANSWER_MS, bundlePathOf, createRelease, writeOwnRecord } from "./release";
import { EngineAway } from "./engine-away";
import { Pair, type PairState } from "./pair/pair";
import { mayLeave, quitQuestion, systemEnds, type QuitChoice } from "./pair/quit";
import { appHello, devOverridesAllowed, pairEnv, readAppToken, readStartInfo } from "./pair/start";
import { endTalksWithSleep, ENGINE_SAID, requestSendWith, requestTalk, requestUserSend } from "./ui/engine-send";
import { sentFiles } from "./ui/sent-with";
import { daemonEndpoint, dial as dialDaemon, RpcCallError, type DaemonClient } from "./protocol/client";
import { FileGrants, answersFor } from "./ui/file-grants";
import { OptionalCalls } from "./pair/optional-calls";
import { loadWithRetry } from "./pair/setup-retry";
import { testTimeScale } from "./test-scale";
import { anyReady, guideOpens, guideStepsAside, listProviders, pageCall, type CorePage } from "./core-pages";
import { SETTINGS_PART, type KeyTarget } from "./ui/tree-calls";
import { AnswerKey, KeyRegistration, fileVault, memoryVault, safeStorageVault } from "./answer-key";
import { AppLog, appLogPath, LineLimiter } from "./app-log";
import { fileLine } from "./file-log";
import { REPLY_FAILURE } from "../../../../packages/app-release/src/reply-log";
import { appOwnLoad, StallWatch } from "@waifucave/moss-app-release/stall-watch";
import { answerAside, SmallWindow, useShown } from "@waifucave/moss-app-release/small-window";
import { reviewAnswer } from "../../../../packages/app-release/src/card-review";
import { installGpuGuard, nodeGpuFiles, watchDrawing } from "@waifucave/moss-app-release/gpu-guard";
import { leaveAtSignal } from "@waifucave/moss-app-release/system-end";
import { Answers, Leaving } from "@waifucave/moss-app-release/leaving";
import { keepLastLook, readLastLook } from "@waifucave/moss-app-release/last-look";
import { StartClock } from "@waifucave/moss-app-release/start-time";
import { devCopyOf, devCopyTitle, followInstalledHost } from "@waifucave/moss-app-release/dev-copy";
import { watchAway, WINDOW_PAUSED_CHANNEL, WINDOW_PAUSED_SYNC_CHANNEL, WINDOW_RESTING_CHANNEL, WindowPauseTracker } from "@waifucave/moss-app-release/window-pause";
import { LAYER_CALL_MAX, LayerLinks } from "./layer-links";
import { placeWindow, TitleDrag } from "./ui/window-drag";
import { KeyLog, PasteModes, keyBytes, preparePaste } from "./terminal-input";
import { OWN_ELEMENT, SealedFrames } from "./sealed";
import type { PressRef } from "./press-bound";
import { PressPoints, pressDownFor } from "./press-point";
import { BrowserAreaFrames, isBrowserEvent, ViewBindings } from "./ui/browser-calls";
import { FRESH_LIMIT_MS, NOT_CHECKED_REASON, NOT_SHOWN_REASON, ownCardPage, pinVisible, SEALED_LOOK_NOW } from "./sealed-pages";
import { translate } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { LostWork } from "./lost-work";
import { automaticQuestion, joinWords, nativeText, pageQuestionWords, pageSaveWords } from "./native-words";
import { AtDesk } from "./at-desk";
import { cardNotice, CardNotices, cardOver, clickPlace, Notifications, systemId, takeLeft, type AboutSession } from "./notify";
import { gateAnswer, RegistryReadOrder } from "./registry-gate";
import { CardKeys, CardNotes, isCardKey, nextLevel, stepOf } from "./card-extras";
import { appShortcut, closeChordGoes, fallbackMayShow, fallbackOnVisibility, newSessionPress, sealedInputAllowed, tabChord, type TabChord } from "./shortcuts";
import { SystemKey, systemKey } from "./system-key";
import { UpdateNews } from "./news";
import { AWAY_INSTALL_MS, InstallAttempts, InstallGate, installKindOf, runsFromImage, startUpdater, updateNotice, WentBack, writeInstallMarker, type Updater } from "./updater";
import { UPDATE_CHANGED, UpdateRow } from "./update-row";
import { UnsavedReporter, UpdateConsent, withLocalUnsaved } from "./unsaved-report";
import { FEED_SEAM_MARKER, testFeedFromEnv } from "@waifucave/moss-app-release/test-feed";
import { devAppIcon } from "./icons";
import { CodePanel } from "./code-panel";
import { AppTray } from "./tray";
// lane HS: start
import { visibleOnXvfb, visibleSurface, xServerNow } from "@waifucave/moss-app-release/xvfb-visible";
import { markEmits, startHangStack, traceMark, type Emitting } from "./hang-stack";
import { liveFrames } from "./live-frames";
import { Worker } from "node:worker_threads";
import { desktopProgram, headlessUserData, hostHello, hostIdentity, hostProfileAndHome, hostStartInfo, hostTrayMenu, midWorkWarning, takeHostLock, type HostLock, type HostTrayActions, hostFromCheckout } from "./host-program";
import { EngineWatch, HOST_ENGINE_GONE_MS, hostBundlePath, installHostHandlers, leaveFor, sayHostReady, sayLeaving, stopEverything, type HostRuntimeDeps } from "./host-runtime";
import { fallbackHere as fallbackHereOf, fallbackMayDraw, hostOwnsScreen, mountPlan, syncCodeTray, type MountPlan } from "./mount-plan";
import { drawerExempt, overlayStandsDown, surfacesReport } from "./host-stacking";
import { giveKeyBack, handBack as islandKeyHandBack, shrank as boundsShrank } from "./island-key";
import { FocusHandBack } from "./focus-handback";
import { RemoteViews } from "./browser/remote-view";
import { RemoteScreens } from "@waifucave/moss-app-release/remote-screen";
import { FloatingPicture } from "./float/controller";
import { canFloat, type Floating } from "./float/model";
import { electronFloatWindow } from "./float/window";
import { streamCommandOf } from "./browser/stream-command";
import { electronRemoteViewport } from "./browser/remote-viewport";
import { TabFrameSender, tabStreamData } from "./browser/frame-sender";
import { NDJSON_MAX_LINE_BYTES, pluginIdToSegment, PRIVATE_CHATS_FEATURE, SURFACE_MOUNTS, type HostState, type MountList, type SessionView } from "@waifucave/moss-protocol";
import { WaitingSessions, type WaitingRow } from "./waiting";
import { CODE_ICON_FLAGS, IconMenu, type IconAsk } from "@waifucave/moss-app-release/icon-menu";
import { OpenedPaths, pathsIn, sorted } from "@waifucave/moss-app-release/opened-paths";
import { IconSessions } from "./icon-sessions";
// lane HS: end
import { appFills, checkMask, displayFor, displayKey, inMask, maskRects, notePlace, placeOn, slideTo, standLine, zoomOf, type Mask } from "./surface-places";
import { DEFAULT_PREFS, readPrefs, withLegacyHidden, writePrefs, type AppPrefs } from "./prefs";
import { FourFingerTap, loadTouches, type TouchAddon } from "./touch-tap";
import { pairStatusLine, type TrayLine, type TrayState, linesHere } from "./tray-menu";
import { readUiPlugins, type UiPluginExtras } from "./ui/model";
import { CLICK_THROUGH_NEAR_MS, CLICK_THROUGH_POLL_MS, cursorNear, ClickThrough, fitsOneCall, MenuGate, SendGate, SESSION_PICTURES_MAX, sendImages, sendTarget, PointerLog, ViewFrames, checkRegions, surfaceBounds, surfacePlacement, surfaceSize, type Hold, type MenuItem, type Rect } from "./ui/brokers";
import type { OpenTarget, SurfaceEnvironment } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { IpcStats, cpuMeter, ipcStatsOn, startIpcStats } from "./ui/ipc-stats";
import { endWedgedParts, guardContents, hardenSession, installIpc, installUiSession, pageAnswers, registerSchemes, startCensus } from "./ui/electron";
import { madePageOf, readMadePage } from "./ui/app-page";
import { FrameWatches } from "./ui/frame-watches";
import { LAYER_SCHEME } from "./ui/documents";
import { CLIPBOARD_WRITE, clipboardWriteAllowed, CopyPresses } from "./ui/clipboard";
import { micHandlers } from "./ui/microphone";
import { LayerError, STAYED_UP_MS, surfaceSettingHolds, UiRuntime, type PartEnd, type SealedAskOutcome } from "./ui/runtime";
import { HeldBy } from "./held-by";
import { HELD_CHANNEL } from "./held-press";
import { PluginKeys, keysMayRun, type HoldStep } from "./plugin-keys";
import { WebViews, isWebViewContents, webSpec } from "./ui/web-views";
import type { Os } from "./ui/spots";
import { CardReplacer } from "./card-replace";
import { FallbackNet } from "./fallback-net";
import { KeptWindows, MAIN } from "./kept-windows";
import { PrivateChatsHere } from "./private-chats";
import { cleanAsk, dropDecision, listedSessions, MAX_SESSION_WINDOWS, newWindowBounds, restorePlan, SessionWindowBook, SESSION_WINDOW_MIN, sessionWindowTitle } from "./session-windows";
import { APP_EVENT_AREAS, focusedWindowOf, MAIN_WINDOW, previewMainState, mossFront, FrontWatcher, islandMayDraw, ownChangeMayDraw, placeFromEngine, PlacementBook, PresenceReporter, pressMayBeTaken, pressRefusal, placeLine, showingOf, listCardsUntilRead, windowShowsCard, pressWindowIsOpen, netMove, type CardPlace, type PressSource } from "./card-place";
import { notifierTells } from "@waifucave/moss-protocol/card-starter";
import { appThere, behindDialog, bringWindowForward, leftToTheWindow, waitsForTheWindow, isOwnChangeCard, isPairingCard, needsYouSwitch, dimsUnderOwnCard, ownCardPlace, ownCardsIn, ownCardsOf, tellsOwnChange, ownChangeMayDock, OwnChangeNotifier } from "./own-change";
import { afterTap, afterTray, appIsRegular, mainWindowFront, surfaceShown, type MainWindowState, type PutAway } from "./front-rules";
import { sealedTermsText } from "./sealed-terms";
import { hasRoom, hideScript, LOOK_AGAIN_MS, lookAgainScript, redraw } from "./sealed-redraw";
import { linuxSession, mainWindowPlan, surfaceDrawsOffscreen, MAIN_WINDOW_MIN, surfaceWindowPlan, TITLE_BAR_HEIGHT, webPreferences, windowButtons, windowColours, windowsHasAcrylic } from "./window";

// First of all, before any window or daemon connection: a debugging switch on the signed app would drive its renderer
// around the daemon's check of who connects (debug-guard.ts).
{
  // A test-marked build (the define, folded out of a real one) may open its DevTools port on loopback for the UI run.
  const refused = refusedLaunchSwitches({ argv: process.argv, hasSwitch: (n) => app.commandLine.hasSwitch(n), packaged: app.isPackaged, env: process.env, testBuild: app.isPackaged && existsSync(join(process.resourcesPath, TEST_BUILD_MARKER)), testDebug: typeof __MOSS_TEST_BUILD__ === "string" && process.env.MOSS_TEST_DEBUG === "1" });
  if (typeof __MOSS_TEST_BUILD__ === "string" && process.env.MOSS_TEST_DEBUG === "1") process.stdout.write("[moss-app] test-marked build: the DevTools port is open on loopback for the UI run\n");
  if (refused.length > 0) {
    process.stderr.write(`moss: refusing to start with ${refused.map((n) => `--${n}`).join(", ")} (a debugging or secret-logging switch)\n`);
    app.exit(2);
    process.exit(2);
  }
}

// lane HS: start. Which program this process is: MOSS Code's window, or the background host (host-program.ts), and its
// identity; the host's lock, taken once the single-instance lock is (below).
const program = desktopProgram(process.argv, process.execPath);
// lane HS: the host's profile and home (the dev helper is the dev profile on its own home, whatever Launch Services passed).
const hostWhere = program === "host" ? hostProfileAndHome(process.env, process.execPath, homedir()) : undefined;
const identity = hostWhere !== undefined ? hostIdentity(hostWhere.profile) : appIdentity(resolveAppProfile(process.env));
let hostLock: HostLock | null | undefined;
// The live preview's own build of the app (apps/desktop/scripts/build.ts --preview, which only scripts/preview/run.ts passes): `false`
// in every other build. Compile-time only, tested inline wherever a path or a name of its own is read, so a release build and the test
// twin carry none of it (scripts/test-build.ts PREVIEW_ONLY_APP_STRINGS and the label are what the build's gate looks for).
declare const __MOSS_PREVIEW_BUILD__: string | false | undefined;
/** This process is the preview: ONE window of MOSS Code from source on a throwaway home, and nothing else on the screen. */
const preview: boolean = typeof __MOSS_PREVIEW_BUILD__ === "string";
/** What the preview mounts: its main window and nothing else (mount-plan.ts's MountPlan, fixed). */
const PREVIEW_PLAN: MountPlan = { mainWindow: true, surfaces: false, background: false, tray: "none", browser: false, drawsCards: true };
/** What this process runs (mount-plan.ts): from the hello's mount list, and the host's state for a window. */
// lane HS: a window mounts only its own points until the engine's hello says more (never an island the host may own,
// drawn for a moment before the mount comes); an engine whose hello names no mount gets today's whole list then.
let mountNow: MountPlan = preview ? PREVIEW_PLAN : mountPlan(program, program === "host" ? SURFACE_MOUNTS.host : SURFACE_MOUNTS.code);
let helloMount: MountList | undefined;
let mountSaid = false;
let hostStateNow: HostState | undefined;
/** lane HS: the engine stopped trying to start the host (`host_changed`'s `gaveUp`), and whether the notice was shown. */
let hostGaveUp = false;
/** The dev copy: whether the installed MOSS's host runs beside it (`followInstalled`); until the first look answers it counts as running. */
let installedUp = true;
/** Nothing draws the island: the engine gave up on the host, or this is the dev copy with no host of its own or beside the installed MOSS's (two
 *  engines would each draw one at the same notch); the window then shows the cards (its fallback card), as the engine's router places them. */
const islandGone = (): boolean => hostGaveUp || (devCopy !== undefined && (!hostOwnsScreen(hostStateNow) || installedUp));
/** The dev copy's host beside the installed MOSS's: the island and the pill, which each stand in one place, are the other's. */
const besideInstalled = (): boolean => program === "host" && devCopy !== undefined && installedUp;
/** What this process draws of the island's cards (mount-plan.ts), `besideInstalled` too. */
const cardsHere = (): { drawsIsland: boolean; hasWindow: boolean } => fallbackHereOf({ ...mountNow, surfaces: mountNow.surfaces && !besideInstalled() }, islandGone());
let hostDownNoticed = false;
// lane HS: end
const args = parseLaunchArgs(process.argv, process.env);
const headless = args.headless;
/** A measuring run (`MOSS_TEST_INVISIBLE=1`, or `hidden` to leave the main window away; headless, no `--moss-capture`; unpackaged or
 *  test-marked only): the windows are real, composited and throttled as the owner's are, but shown at opacity 0 and deaf to the
 *  mouse (`showInvisible`), so nothing is seen or touched on the screen. An offscreen or unthrottled headless window hides what the
 *  owner's app does while it idles. */
const invisible: "shown" | "hidden" | undefined = headless && args.capture === undefined && (!app.isPackaged || typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string")
  ? (process.env.MOSS_TEST_INVISIBLE === "1" ? "shown" : process.env.MOSS_TEST_INVISIBLE === "hidden" ? "hidden" : undefined)
  : undefined;
const home = hostWhere?.home ?? daemonHome(process.env);
const guideProgress = setupProgress(home, "code");
/** CI only (xvfb-visible.ts): the windows an acceptance run drives as real, fully visible windows on a virtual display, when every guard holds: the host's
 *  island and pill (`visibleXvfb`), and MOSS Code's own windows (`shownOnXvfb`). */
// The guard is the compile-time expression itself, so a release build (both marks `false`) folds it and carries none of xvfb-visible.ts.
const onXvfb = headless && args.capture === undefined && invisible === undefined && (typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string")
  ? visibleOnXvfb({ platform: process.platform, env: process.env, server: () => xServerNow() })
  : { on: false, line: undefined as string | undefined };
const visibleXvfb = { on: onXvfb.on && program === "host" };
const shownOnXvfb = onXvfb.on && program !== "host";
/** No other surface than the one window: a headless run draws nothing, the preview draws only its window. */
const quiet: boolean = headless || preview;
/** What the preview's command hands its app: the words the window says it is (its title and one plain line), the file whose changes
 *  reload the window, and a fixed appearance. Read inline from the compile-time mark, never from a helper. */
const previewBanner: string | undefined = typeof __MOSS_PREVIEW_BUILD__ === "string" ? process.env.MOSS_PREVIEW_BANNER : undefined;
const previewReloadFile: string | undefined = typeof __MOSS_PREVIEW_BUILD__ === "string" ? process.env.MOSS_PREVIEW_RELOAD_FILE : undefined;
const previewAppearance: string | undefined = typeof __MOSS_PREVIEW_BUILD__ === "string" ? process.env.MOSS_PREVIEW_APPEARANCE : undefined;
/** The control door's socket and token (`--control` only; apps/desktop/src/main/preview-control.ts). Absent: no door is opened. */
const previewControlSocket: string | undefined = typeof __MOSS_PREVIEW_BUILD__ === "string" ? process.env.MOSS_PREVIEW_CONTROL_SOCKET : undefined;
const previewControlToken: string | undefined = typeof __MOSS_PREVIEW_BUILD__ === "string" ? process.env.MOSS_PREVIEW_CONTROL_TOKEN : undefined;
/** The test-marked build's label (scripts/test-build.ts): `false` in every real build, a string only in a test one. */
declare const __MOSS_TEST_BUILD__: string | false | undefined;
// The source acceptance run's own build of the app (apps/desktop/scripts/build.ts --acceptance, which only
// scripts/acceptance/run.ts passes): its label, `false` in every other build. Like the test mark it is tested inline in
// each condition, so a release build has none of what it guards (scripts/test-build.ts's gate checks).
declare const __MOSS_ACCEPTANCE_BUILD__: string | false | undefined;
// The smoke run's test-only inputs: read only in a test build or the acceptance build, so a real build carries no trace of the names
// (the marker gate in scripts/test-build.ts looks for them).
const SMOKE_SEALED_CLICK: string | undefined = typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string" ? process.env.MOSS_SMOKE_SEALED_CLICK : undefined;
const SMOKE_SEALED_FALLBACK: boolean = (typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string") && process.env.MOSS_SMOKE_SEALED_FALLBACK === "1";
const SMOKE_DROP_FRESH: boolean = (typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string") && process.env.MOSS_SMOKE_DROP_FRESH === "1";
// A test-only pin of the sealed page's own periodic verdict to "visible" (so a press reaches the fresh-report check, never the page's old gate).
const SMOKE_PIN_VISIBLE: boolean = (typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string") && process.env.MOSS_SMOKE_PIN_VISIBLE === "1";
pinVisible.on = SMOKE_PIN_VISIBLE;
// A test-marked build (compile-time only; a real build compiles this out): Chromium's mock keychain from the start, and
// a refusal to start where it would still reach the login keychain or the live home (test-build.ts).
if (typeof __MOSS_TEST_BUILD__ === "string") {
  process.stdout.write(`[moss-app] ${__MOSS_TEST_BUILD__}: a test-marked build, never for release\n`);
  app.commandLine.appendSwitch("use-mock-keychain");
  const refused = testBuildAppRefusal({ mockKeychain: app.commandLine.hasSwitch("use-mock-keychain"), home, account: userInfo().homedir });
  if (refused !== undefined) {
    process.stderr.write(`${refused}\n`);
    app.exit(2);
    process.exit(2);
  }
}
// The preview (compile-time mark): Chromium's mock keychain from the start, and a refusal to start where it would reach the login
// keychain, the live home or a packaged install: it runs from source (unpackaged), on a temp home, nowhere else.
if (typeof __MOSS_PREVIEW_BUILD__ === "string") {
  process.stdout.write(`[moss-app] ${__MOSS_PREVIEW_BUILD__}: the live preview's build, never for release\n`);
  app.commandLine.appendSwitch("use-mock-keychain");
  const refused = app.isPackaged
    ? "moss: refusing to start: this is the live preview's build, and a packaged app never runs it"
    : testBuildAppRefusal({ mockKeychain: app.commandLine.hasSwitch("use-mock-keychain"), home, account: userInfo().homedir });
  if (refused !== undefined) {
    process.stderr.write(`${refused}\n`);
    app.exit(2);
    process.exit(2);
  }
}
const here = dirname(fileURLToPath(import.meta.url));
const dirs = { core: join(here, "..", "renderer", "core"), layer: join(here, "..", "renderer", "layer") };
const devIcon = devAppIcon({ profile: identity.profile, packaged: app.isPackaged, platform: process.platform });
/** The dev host's helper that runs a checkout's build (scripts/dev-app.ts): Electron takes it for a packaged app by its name, and it is none. */
const packaged = app.isPackaged && !hostFromCheckout(process.execPath, process.resourcesPath);
/** The dev copy (`bun run dev:copy`; unpackaged and dev only, never a packaged build): its mark in the title, and no island in its windows. */
const devCopy = devCopyOf(process.env, { packaged, profile: identity.profile });
const os: Os = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux";

// Before anything else: no Dock icon until a window is shown, and none at all in a headless run.
if (process.platform === "darwin") app.setActivationPolicy("accessory");
app.setName(identity.productName);
if (process.platform === "win32") app.setAppUserModelId(identity.appId);
// A headless run keeps everything it writes in its own (temporary) home; so does a test-marked build.
if (headless || preview || typeof __MOSS_TEST_BUILD__ === "string") {
  // lane HS: the host's own folder, never the window's (host-program.ts).
  app.setPath("userData", headlessUserData(home, program, identity.profile));
  app.setPath("sessionData", join(headlessUserData(home, program, identity.profile), "session"));
}
// A GPU that keeps dying (a VM, Remote Desktop, a broken driver) must not end in Chromium's "GPU process isn't usable. Goodbye.": after two
// unexpected GPU exits in a run the next start draws in software (`disableHardwareAcceleration`, which must run before `ready`); the flag clears
// itself (packages/app-release/src/gpu-guard.ts). Nothing is shown.
const gpuGuard = installGpuGuard(app, nodeGpuFiles, (l) => console.log(`[desktop] ${l}`));
const drawnPlain = watchDrawing(app, (plain) => runtime?.setOpaque(plain));
/** The app's one end, whoever asks for it: a Quit, the system, an update. */
const ways = new Leaving({ app, answers: pageAnswers, windows: () => BrowserWindow.getAllWindows(), log: (line) => log(line) });
// A headless run, a test-marked build and the acceptance run's build play no sound: the bots' voices still play through
// the player (its clock and counters run), muted at Chromium's output.
const silent = headless || preview || typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string";
if (silent) app.commandLine.appendSwitch("mute-audio");
// A Windows runner has no GPU: Chromium's GPU process dies there and, after a few deaths, the app with it. A headless test or
// acceptance build draws in software (compiled out of a release, which carries neither marker).
if (process.platform === "win32" && headless && (typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string")) app.commandLine.appendSwitch("disable-gpu");
// Every plugin origin in a process of its own (S9).
app.commandLine.appendSwitch("site-per-process");
// No proxy at all, from the first request: every session's own direct proxy comes too late for what Chromium does as it
// starts (the UI test's net log caught a `wpad` lookup on Windows).
app.commandLine.appendSwitch("no-proxy-server");
const session_ = linuxSession(process.env);
registerSchemes();

// Bots can read `<home>/logs`, so the file gets only what `fileLine` (file-log.ts) lets through: checks, numbers, lifecycle lines and error
// kinds, never an error's message or stack, a card's id or a page's address. The process's output keeps every line. A test-marked or acceptance
// build (never a person's, its home is a temporary one) writes the raw line to the file too: the acceptance run reads its steps' evidence there
// (with the time of each line), and the filter itself is held by file-log.test.ts.
const rawFileLines = typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string";
const appLog = new AppLog(appLogPath(home));
function log(line: string): void {
  process.stdout.write(`[moss-app] ${line}\n`);
  appLog.write(rawFileLines ? line : fileLine(line));
}
// Where the start's seconds go: one line per step with its milliseconds since the process started (start-time.ts).
const startClock = new StartClock(log);
startClock.at("main process running");

// A packaged app never shows Electron's "A JavaScript error occurred in the main process" box: an uncaught exception or
// an unhandled rejection is one line in the process's output with its stack (the file gets its kind only, `fileLine`), and the app goes on. A test-marked or acceptance build
// keeps the default loud behaviour, so a run still fails on one.
if (app.isPackaged && typeof __MOSS_TEST_BUILD__ !== "string" && typeof __MOSS_ACCEPTANCE_BUILD__ !== "string") {
  const note = (kind: string, err: unknown): void => {
    try {
      log(`main: ${kind}: ${err instanceof Error ? `${err.name}: ${err.message}\n${err.stack ?? ""}` : String(err)}`);
    } catch { /* nothing more to do */ }
  };
  process.on("uncaughtException", (err) => note("uncaught exception", err));
  process.on("unhandledRejection", (err) => note("unhandled rejection", err));
}

// The dev overrides (the daemon binary, the app token) count only in a dev or unpackaged run.
const env = pairEnv(process.env, devOverridesAllowed({ packaged, profile: identity.profile }));
// lane HS: the host reads the engine's start file for it (host-program.ts), the window the pair's.
const start = program === "host" ? hostStartInfo(home) : readStartInfo(home, process.argv);
const safeMode = start.safeMode || args.safeMode;

let runtime: UiRuntime;
let pair: Pair;
let browser: BrowserHost | undefined;
// lane HS: MOSS Code's tray or the host's (the one menu-bar icon once a host runs).
let tray: { show(state: TrayState): void; setShard(value?: string): void; destroy(): void } | undefined;
let mainWindow: BrowserWindow | undefined;
let leaving = false;
let shuttingDown = false;
/** A TERM, INT or HUP arrived: nobody is at a card (`mayLeave` never asks for source `signal`). */
let signalled = false;
/** When the Mac said it is shutting down or logging out while a panel held unsaved work (0: it didn't). */
let systemEndsAt = 0;
let updater: Updater | undefined;
/** Settled once `updater` is there. */
let updaterStarts: Promise<void> | undefined;
/** What came of the installs this version started. */
const attempts = new InstallAttempts(home, "code", app.getVersion(), log);
/** Whether the person put this earlier copy in a newer one's place. The host may run from MOSS's copy: it says nothing of this app's. */
const wentBack = program === "code" ? new WentBack(home, "code", app.getVersion(), log) : undefined;
// One release for everything (spec §3.1; release.ts). This app's release, its bundle (what its record names), and the two
// things it can be told: it is behind the engine (it updates itself before it connects), or ahead of it (it asks for its
// engine to be brought in and says it waits for work to finish).
// The release stand-ins below are read by a test build and the acceptance build only (a release build folds them out).
const ownRelease = appRelease(app.getVersion(), (typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string") ? process.env.MOSS_TEST_APP_RELEASE : undefined);
// A test build may name the bundle its record carries (the acceptance run's stand-in app folder); a release build never reads it.
const ownBundle = ((typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string") ? process.env.MOSS_TEST_APP_BUNDLE : undefined) ?? bundlePathOf(app.getPath("exe"), process.platform, process.env);
/** Tells the engine how many panels hold unsaved work (a count only; the names stay here) so no planned restart cuts them (`unsaved-report.ts`). */
const unsavedReport = new UnsavedReporter({
  // The host (no window, no panel) holds nothing: it never reports.
  enabled: program !== "host",
  count: () => unsavedPanels().length,
  after: (ms, fn) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); },
  log: (line) => log(line),
});
/** An update that restarts the app or its engine (the catch-up's install, "Switch now") while a panel holds unsaved work: the one question
 *  (`unsavedAllowed`, naming the files), asked once; on the yes the engine is told nothing is held. */
const updateConsent = new UpdateConsent({
  panels: () => [...(runtime?.heldPanelIds() ?? []), ...privateChats.ids.map((id) => `private ${id}`)],
  ask: () => unsavedAllowed("update"),
  release: () => unsavedReport.release(),
});
const { catchUp, event: releaseEvent, bringWatch, notice: releaseNotice } = createRelease({
  engineRoom: (bundlePath) => { const missing = engineRoomMissing(bundlePath, home); return missing === undefined ? undefined : roomText(missing); },
  ...((typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string") ? { stand: { outcome: process.env.MOSS_TEST_UPDATE_OUTCOME, retryMs: process.env.MOSS_TEST_RELEASE_RETRY_MS } } : {}),
  updater: () => updater,
  updaterReady: () => updaterStarts,
  // This app can do nothing until it is updated, so a second try comes at once.
  mayTry: (version) => attempts.mayTry(version, 2),
  began: (version) => attempts.began(version),
  whyNot: () => attempts.whyNot,
  withdrawn: () => attempts.withdrawn(),
  heldBack: (version) => wentBack?.holds(version) === true ? wentBack.from : undefined,
  // The catch-up's install quits the app and loses what a panel holds unsaved: the one question first (`updateMayGo`).
  mayInstall: () => updateConsent.mayGo(),
  // An install that did not start: the panels are held again for the engine.
  installFailed: () => { updateConsent.reset(); unsavedReport.resume(); },
  // The way out for an app that can never connect: the engine of its own bundle takes the home's engine out (`engine reset`), and the next start installs its own.
  resetCommand: () => engineResetCommand(locateDaemonBinary({ env, packaged, resourcesPath: process.resourcesPath, placement: true }), env),
  bring: async (p) => await pair.client!.request<{ state: "waiting" | "switching" }>("release.bring", p, BRING_ANSWER_MS),
  // A switch whose new engine hasn't answered: start it through the OS (the login item runs it under `supervise`; with none registered, register it first).
  // A test-marked build never registers a login item or starts the daemon through the OS.
  startEngine: async () => {
    const binary = installedEngine ?? locateDaemonBinary({ env, packaged, resourcesPath: process.resourcesPath });
    if (binary === undefined || typeof __MOSS_TEST_BUILD__ === "string") return false;
    return await startEngineThroughOs(identity.profile, cliLauncher({ binary, home, profile: identity.profile }), log);
  },
  changed: (n) => {
    for (const w of appWindows()) runtime.rootMessage(w.id, { type: "respot" });
    tray?.show({ safeMode: runtime.safeMode, strings: runtime.coreStrings(), ...(n === undefined ? {} : { status: translate(runtime.coreStrings(), n.kind === "waiting" || n.kind === "switching" ? "moss.core.tray.waiting" : n.kind === "engine-down" ? "moss.core.tray.engineDown" : n.kind === "offline" ? "moss.core.tray.offline" : "moss.core.tray.updating") }) });
  },
  log: (line) => log(line),
});
/** What the last update changed, for the new session page (`news.ts`). */
const updateNews = new UpdateNews(home, app.getVersion());
/** Whether nobody has used this computer for AWAY_INSTALL_MS: the system's own idle time. Where the system can't tell (some Linux desktops), it
 *  says 0 and an update waits for the person's press or Quit. A headless run has nobody at it; its test names the idle seconds otherwise. */
function personAway(): boolean {
  if (typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string") {
    const named = process.env.MOSS_TEST_IDLE_SECONDS;
    if (named !== undefined) return Number(named) * 1000 >= AWAY_INSTALL_MS;
  }
  return headless || powerMonitor.getSystemIdleTime() * 1000 >= AWAY_INSTALL_MS;
}
/** Whether the person is at this computer, for the engine (`app.atDesk`). */
const atDesk = new AtDesk(process.platform);
let screenIsLocked = false;
/** Whether nothing answers on the engine's endpoint and its process has ended, within `maxMs`. */
const noEngine = (maxMs?: number) => engineGone({ home, log: maxMs === undefined ? log : () => {}, answers: async () => { const c = await dialDaemon(daemonEndpoint(home), 500); c?.close(); return c !== undefined; } }, maxMs);
/** When a downloaded update installs (updater.ts): at the person's "Relaunch to update" or Quit; by itself only while nobody is there. */
const installs = new InstallGate({
  status: async () => {
    const r = await pair?.client?.request<{ idle?: unknown; busy?: unknown }>("update.status", {}, 5_000);
    if (typeof r?.idle !== "boolean") return undefined;
    // The idle install never asks: a panel holding unsaved work is busy (`withLocalUnsaved`), until the person pressed and said yes to it.
    return withLocalUnsaved({ idle: r.idle, busy: Array.isArray(r.busy) ? r.busy.map(String) : [] }, updateConsent.uncovered());
  },
  apply: async () => {
    const r = await pair?.client?.request<{ at?: unknown }>("update.apply", {}, 15_000);
    return r?.at === "now" || r?.at === "when-idle" ? r.at : undefined;
  },
  exiting: async () => {
    // Only after the person's yes (an idle install never starts over one): as `restart` ends them.
    if (privateChats.size > 0) await privateChats.end(pair.client);
    return pair.exiting("update");
  },
  away: personAway,
  unsavedMayGo: (saidYes) => { updateConsent.fresh(); return saidYes ? updateConsent.again() : updateConsent.mayGo(); },
  unsavedHeldAgain: () => { updateConsent.reset(); unsavedReport.resume(); },
  changed: () => updateRow.changed(),
  stopApp: () => leaveApp(),
  daemonGone: () => noEngine(),
  engineDown: () => noEngine(1_000),
  unsavedHere: () => updateConsent.uncovered() > 0,
  install: (relaunch) => updater?.install(relaunch) ?? false,
  mayTry: (version) => attempts.mayTry(version),
  heldBack: (version) => wentBack?.holds(version) === true,
  began: (version) => attempts.began(version),
  withdrawn: () => attempts.withdrawn(),
  notBegun: (version) => attempts.notBegun(version),
  // The app's side is down and no install came: start again (the pair comes back with it), or end a Quit with an error.
  recover: (relaunch, why) => {
    log(`updater: ${why}; ${relaunch ? "starting again" : "quitting"}`);
    if (relaunch) app.relaunch();
    ways.exit(relaunch ? 0 : 1);
  },
  after: (ms, fn) => { setTimeout(fn, ms); },
  every: (ms, fn) => {
    const t = setInterval(fn, ms);
    return () => clearInterval(t);
  },
  log: (line) => log(line),
});
/** The sidebar's "Relaunch to update" (`update-row.ts`). */
const updateRow = new UpdateRow({
  stand: () => installs.stand,
  press: () => installs.press(),
  tell: (pluginId) => runtime?.pluginMessage(pluginId, { type: "api-event", pluginId, method: CORE_EVENT_NOTIFICATION, params: { type: UPDATE_CHANGED } }),
});

if (!app.requestSingleInstanceLock()) {
  app.exit(0);
} else if (args.quit) {
  // A first launch that only says "quit": nothing is running to quit, and nothing is opened.
  app.exit(0);
} else {
  // Only the copy that runs: a second one that met the lock has left, and says nothing of what ran here.
  wentBack?.runs();
  gpuGuard.ownStart();
  // lane HS: start. The host lock, an OS lock for this process's life: a second live host quits before its hello.
  if (program === "host") {
    hostLock = takeHostLock(home, process.platform);
    if (hostLock === null) {
      process.stdout.write("[moss-app] another background host holds the lock: this one leaves\n");
      app.exit(0);
    }
  }
  // lane HS: end
  app.on("second-instance", (_event, argv) => {
    const second = parseLaunchArgs(argv);
    if (second.quit) void requestQuit("launcher");
    else if (!headless) { if (second.ask !== undefined) openAsked(second.ask); else void openMainWindow(); if (app.isPackaged) openedPaths.add(pathsIn(argv)); }
  });
  // Dropped on the Dock's icon or opened with MOSS Code: the Mac says it here, also before the app is ready.
  app.on("open-file", (event, path) => { event.preventDefault(); if (program === "code" && !quiet) openedPaths.add([path]); });
  app.on("window-all-closed", () => {
    // Closing a window only closes it: the app stays in the menu bar. The preview has no menu-bar icon: closing its window ends it
    // (and the command that started it ends the engine and the fakes it started, and removes its folders).
    if (preview) void requestQuit("window");
  });
  // The app's guards on every webContents but the MOSS Browser's (its tabs, the windows its pages open and its
  // viewport pages), which lane L's own policy covers (ruling R11); `isBrowserContents` holds from creation on.
  // lane HS: start. A headless run (the tests', the host's from a checkout) may never draw on the screen: any window of either
  // program shown at more than zero opacity is said in the log, which the acceptance run fails on.
  app.on("browser-window-created", (_event, win) => {
    win.on("show", () => {
      if (!headless) return;
      if (shownOnXvfb && win === shownHere) return; // MOSS Code's own window there, shown by showMainWindow
      if (visibleXvfb.on && visibleSurface(true, [...surfaces.values()].find((x) => x.win === win)?.id)) return; // the one exemption: the island and the pill on CI's virtual display (xvfb-visible.ts)
      let opacity = 1;
      try { opacity = win.getOpacity(); } catch { /* a platform without window opacity */ }
      if (opacity > 0) log(`window: shown while headless (${program}: ${win.getTitle().slice(0, 80)})`);
    });
    // R12: the program that draws the screen's surfaces says where they are whenever one shows, hides or moves.
    for (const e of ["show", "hide", "moved", "resize", "closed"] as const) win.on(e as "show", () => scheduleSurfacesReport());
  });
  // lane HS: end
  app.on("web-contents-created", (_event, contents) => {
    // The app's one mute: a page made after it was turned on is muted from the start.
    if (prefs.soundMuted) contents.setAudioMuted(true);
    // A run that must make no sound: a page that plays while the switch is somehow missing is said once, loudly.
    if (silent) {
      let said = false;
      contents.on("audio-state-changed", (e) => {
        if (!e.audible || said || app.commandLine.hasSwitch("mute-audio")) return;
        said = true;
        log(`audio: played unmuted in a headless run or a test build (${contents.getURL().slice(0, 80)})`);
      });
    }
    // Web page entries' views keep to their own origin instead (web-views.ts).
    if (!isBrowserContents(contents) && !isWebViewContents(contents)) guardContents(contents, log);
    // A part's sealed button page that never says it shows gets its frame's visibility changed (watchSealedDraw).
    contents.on("did-frame-finish-load", (_e, isMainFrame, processId, routingId) => { if (!isMainFrame) watchSealedDraw(processId, routingId); });
    // A card page is told the scheme as soon as its frame has loaded (it never asks): shown or not, the main frame of a fallback window too.
    contents.on("did-frame-finish-load", (_e, _isMainFrame, processId, routingId) => {
      const f = webFrameMain.fromId(processId, routingId);
      if (f !== undefined && f !== null && !f.detached) tellCardPages([{ url: f.url, send: (channel, scheme) => f.send(channel, scheme) }], nativeTheme.shouldUseDarkColors);
    });
  });
  app.on("before-quit", (event) => {
    if (leaving) return;
    // The system ends the app: it ends itself. Electron's own quit closes the windows that are open now and waits for the list to be empty, and one that opens
    // after that (the app was still starting) keeps the app, and with it the logout.
    if (shuttingDown) { event.preventDefault(); log("quit (os): the system ends the app (the engine is not told to quit)"); prepareStop.abort(); newSessionKey.close(); exitApp(); return; }
    // The OS asked (the Dock's Quit): the app's own Quit stops both halves, so it asks first.
    event.preventDefault();
    void requestQuit("os");
  });
  void app.whenReady().then(ready).catch((err) => {
    log(`start failed: ${why(err)}`);
    if (args.smoke) report({ ok: false, reason: `start failed: ${String(err)}` });
  });
}

/** What an error is called in a log line: its name and a short code, never its message or stack (those can carry words,
 *  a key, a token or a URL). */
function why(err: unknown): string {
  if (!(err instanceof Error)) return "error";
  const code = (err as { code?: unknown }).code;
  return typeof code === "string" || typeof code === "number" ? `${err.name} ${String(code).replace(/[^\w.-]/g, "").slice(0, 40)}` : err.name;
}

/** The operating system's microphone permission, asked on a real app's first press: undefined when it is granted, else a sentence
 *  saying why not. On Windows and Linux Chromium's own permission (the handler above) is the whole gate. */
async function microphoneProblem(): Promise<string | undefined> {
  if (process.platform !== "darwin") return undefined;
  const status = systemPreferences.getMediaAccessStatus("microphone");
  if (status === "granted") return undefined;
  if (status === "denied" || status === "restricted") return "Microphone access is off for MOSS Code. Turn it on in System Settings, under Privacy & Security, Microphone.";
  return (await systemPreferences.askForMediaAccess("microphone")) ? undefined : "Microphone access wasn't allowed for MOSS Code.";
}

async function ready(): Promise<void> {
  startClock.at("ready");
  // The acceptance run's end-of-run report reads these: the app started muted, and no page made sound unmuted.
  if (onXvfb.line !== undefined) log(onXvfb.line);
  if (silent) log(app.commandLine.hasSwitch("mute-audio") ? "audio: muted (a headless run or a test build)" : "audio: NOT muted in a headless run or a test build");
  if (process.platform === "darwin") {
    app.setActivationPolicy("accessory");
    if (headless) app.dock?.hide();
    // Leave the native catalogue (including tinted and clear) in charge on
    // current macOS. An unpackaged copy or older system needs a live fallback.
    else if (!app.isPackaged || Number.parseInt(process.getSystemVersion(), 10) < 26) {
      const updateDock = () => {
        const dark = systemPreferences.getUserDefault("AppleInterfaceStyle", "string") === "Dark";
        const icon = join(here, "icons", dark ? "dock-dark.png" : "dock-light.png");
        if (existsSync(icon)) app.dock?.setIcon(icon);
        else if (devIcon.dock !== undefined) app.dock?.setIcon(join(here, "icons", devIcon.dock));
      };
      updateDock();
      const observer = systemPreferences.subscribeNotification("AppleInterfaceThemeChangedNotification", updateDock);
      app.once("will-quit", () => systemPreferences.unsubscribeNotification(observer));
    }
  }
  powerMonitor.on("shutdown", () => {
    // macOS: an app with unsaved work holds a logout and asks (the quit the system then asks for goes through `requestQuit`, whose Keep
    // open stops it: the system waits until 45 s after it asked, then says it hasn't logged out because the app failed to quit). The
    // question is shown even with no window (the native dialog).
    // Linux: the system gives a delay lock of seconds, not time to answer, so no block there: it goes through as before.
    if (process.platform === "darwin" && heldPanels().length > 0) { systemEndsAt = Date.now(); return; }
    shuttingDown = true;
  });
  // A TERM, INT or HUP (a logout on Linux, a kill, a terminal) is no person at a card: the app leaves at once, asks nothing and doesn't tell the engine to quit.
  // On Linux at a logout its helpers end with it (`leaveAtSignal`).
  const systemEndsApp = (): void => {
    signalled = true;
    shuttingDown = true;
    gpuGuard.leaves();
    // The host's engine hears that it leaves on purpose; the words go out with this call, and nobody waits for the answer.
    if (program === "host") { sayLeaving(hostDeps(), "quit-everything"); hostLock?.release(); }
    log("quit (signal): the system ends the app (the engine is not told to quit)");
    leaveApp();
  };
  gpuGuard.beforeSystemEnd(systemEndsApp);
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    process.on(sig, () => {
      // A second one while the first is still being handled ends the app at once, as a TERM would have.
      if (signalled) { app.exit(0); return; }
      const helpers = app.getAppMetrics().filter((m) => m.type !== "Browser").map((m) => m.pid);
      systemEndsApp();
      leaveAtSignal({ platform: process.platform, helpers, exit: () => ways.exit() });
    });
  }
  // A laptop suspends: the lease goes without leaving, so the bots are taken while this computer sleeps (§6.4,
  // lane H's ask). The daemon decides who takes them; on a wake this machine takes them back itself.
  powerMonitor.on("suspend", () => {
    windowPause.setSuspended(true);
    if (!shuttingDown) void pair?.handOver().then((took) => log(`pair: main.handOver at suspend: ${took ? "ok" : "no"}`));
  });
  powerMonitor.on("resume", () => windowPause.setSuspended(false));
  endTalksWithSleep(powerMonitor, () => endTalks({ sleep: true }));
  // (A run without a screen of a person's has nobody to be away.)
  if (!headless) watchAway({ idle: () => powerMonitor.getSystemIdleTime(), away: (on) => windowPause.setAway(on) });
  // (A surface looks for a full screen only while somebody can see it.)
  const looks = (): void => { for (const s of surfaces.values()) if (s.moves) lookForFullScreen(s); };
  powerMonitor.on("lock-screen", () => { screenIsLocked = true; windowPause.setScreenLocked(true); looks(); });
  powerMonitor.on("unlock-screen", () => { screenIsLocked = false; windowPause.setScreenLocked(false); looks(); });
  if (process.platform === "darwin") {
    powerMonitor.on("user-did-resign-active", () => windowPause.setUserInactive(true));
    powerMonitor.on("user-did-become-active", () => windowPause.setUserInactive(false));
    if (program === "host" && !headless) systemPreferences.subscribeWorkspaceNotification("NSWorkspaceActiveSpaceDidChangeNotification", () => { for (const s of surfaces.values()) if (s.look !== undefined) lookNow(s); });
  }
  await hardenSession(session.defaultSession, log);
  const ui = session.fromPartition(UI_PARTITION);
  await hardenSession(ui, log);
  startClock.at("session hardened");
  // The microphone (ui/microphone.ts): a frame whose own layer holds `microphone` may open it, for audio alone, by one rule
  // for every layer. `hardenSession` refused every permission to
  // every frame; these two handlers (the request and the check, Chromium asks both) are the only exception, for this session
  // alone. They also answer one other thing, a Copy in the app's own parts (ui/clipboard.ts). On a real build the system's own question comes first (the first time, on a Mac); a test or acceptance build
  // answers the check and the request but never asks the system (nothing in a test calls getUserMedia).
  const testBuild = typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string";
  const mic = micHandlers({
    layerScheme: LAYER_SCHEME, holds: (layer) => !preview && runtime?.layerHolds(layer, "microphone") === true, testBuild,
    windowOf: (wc) => (wc === null ? undefined : BrowserWindow.fromWebContents(wc as Electron.WebContents)?.id),
    systemProblem: microphoneProblem,
  });
  const mayCopy = (wc: Electron.WebContents | null, permission: string, requestingUrl: string | undefined): boolean =>
    clipboardWriteAllowed({ permission, requestingUrl, windowId: wc === null ? undefined : BrowserWindow.fromWebContents(wc)?.id }, LAYER_SCHEME, copies);
  ui.setPermissionRequestHandler((wc, permission, callback, details) => permission === CLIPBOARD_WRITE
    ? callback(mayCopy(wc, permission, details.requestingUrl))
    : mic.request(wc, permission, callback, { mediaTypes: "mediaTypes" in details ? details.mediaTypes : undefined, requestingUrl: details.requestingUrl }));
  ui.setPermissionCheckHandler((wc, permission, origin, details) => permission === CLIPBOARD_WRITE
    ? mayCopy(wc, permission, details.requestingUrl ?? origin)
    : mic.check(wc, permission, origin, details));

  runtime = new UiRuntime({
    onThemeChange: () => webViews.themeChanged(),
    os, platform: process.platform, safeMode, log,
    sealed,
    onHoldChange: () => unsavedReport.changed(),
    onWorkLost: (titles) => { lostWork.add(titles); tellBell(); },
    onSurfaceStopped: (windowId) => surfaceGaveUp(windowId),
    windowChanged: (windowId, closed, document) => replacer.lost(windowId, closed, document === undefined ? undefined : `p:${document.processId}:${document.routingId}`),
    onGone: (mount) => {
      views.drop(mount);
      webViews.drop(mount);
      // The watches the frame left open end with it (a turn it took included, §5.4 "Turns").
      for (const w of frameWatches.gone(mount)) {
        browserWatches.delete(w.watch);
        void layerLinks.call(w.pluginId, "plugin.layer.unwatch", { watch: w.watch }).catch(() => undefined);
      }
      // The last visible part of a plugin that subscribed to the `browser` area went: its connection stops hearing tabs.
      viewBindings.gone(mount);
      const lastBrowser = browserAreaFrames.gone(mount);
      if (lastBrowser !== undefined) void layerLinks.call(lastBrowser, "events.unsubscribe", { areas: ["browser"] }).catch(() => undefined);
    },
    systemLanguage: app.getPreferredSystemLanguages()[0] ?? app.getLocale(),
    // The acceptance's tab-flash row (a headless test-marked or acceptance build only, compiled out of a release; the
    // marker gate's TEST_ONLY_APP_STRINGS checks it): frames out of sight sleep after this many ms, not a minute.
    ...((typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string") && headless && /^\d+$/.test(process.env.MOSS_TEST_SLEEP_AFTER_MS ?? "")
      ? { sleepAfterMs: Math.min(60_000, Math.max(1_000, Number(process.env.MOSS_TEST_SLEEP_AFTER_MS))) } : {}),
  });
  runtime.setOpaque(drawnPlain());
  runtime.sessionName = (id) => sessionNames.get(id);
  runtime.botName = (id) => botNames.get(id);
  sealed.unlocks = new UnlockEntries(async (card) => (await pair?.client?.request<{ card: UnlockAbout | null }>("unlock.about", { card }, 10_000))?.card);
  runtime.appIcon = async (computer, id) => (await pair?.client?.request<{ png?: unknown }>("settings.icon", { computer, id }, 5_000))?.png;
  // What came of each part's ask for a card's frames, before the first one was made (the narrow card's diagnosis).
  runtime.onSealedAsk = noteAsk;
  // One place at a time (lane RT): the island is given a card's frames only for a card the engine's router placed on it.
  // lane HS: the host's island draws only what the router placed on it (`card_placed`), never a card it hasn't placed yet
  // (one the router then puts in MOSS Code's window would be drawn twice).
  runtime.cardSurfaceMayDraw = (cardId) => !isOwnChange(cardId) && (program === "host" ? enginePlaces.get(cardId) !== undefined && islandMayDraw(enginePlaces.get(cardId), false) : islandMayDraw(enginePlaces.get(cardId), mainWindowFront(mainState())));
  // A part's Review on a plugin's card: the app's own page for that card, shown now (a fallback already up stays).
  runtime.personsOwn = isOwnChange;
  runtime.onCardPage = async (cardId) => {
    if (isPairingCard(sealed.get(cardId)) || sealed.get(cardId) === undefined || !sealed.isPending(cardId)) return false;
    const own = fallbacks.get(cardId);
    if (own?.win !== undefined && showable(own.win)) {
      own.win.showInactive();
      return true;
    }
    if (own !== undefined) clearTimeout(own.timer);
    fallbacks.set(cardId, { timer: setTimeout(() => undefined, 0), fired: true });
    pagesAsked.add(cardId);
    await showFallbackCard(cardId);
    return true;
  };
  // The UI test's positive control for the DNS probe: never in a packaged app.
  const unguarded = !app.isPackaged && headless ? (process.env.MOSS_TEST_UNGUARDED_LAYERS ?? "").split(",").filter((l) => l !== "") : [];
  const iconsUnserved = new Set<string>();
  // What the user handed plugins' pages (`files.pick*`): tokens, served back at `/_g/` and told to the core.
  const fileGrants = new FileGrants();
  // A card page is made in the look the app draws in then, before it is told anything (sealed-scheme.ts).
  SEALED_LOOK_NOW.read = () => schemeOf(nativeTheme.shouldUseDarkColors);
  installUiSession(ui, runtime, dirs, log, {
    grants: fileGrants,
    unguardedLayers: new Set(unguarded), pluginDataDir: join(home, "plugin-data"),
    // A plugin's icon for the Plugins page's lists: where it is (`plugin.iconSource`, the app's alone), read here.
    pluginIcon: (id) => pluginIconFile(async (pid) => {
      const c = pair?.client;
      if (c === undefined) throw new Error("MOSS Code isn't connected");
      const raw = await c.request("plugin.iconSource", { id: pid });
      const r = PLUGINS_METHODS.pluginIconSource.result.safeParse(raw);
      if (!r.success) throw new Error("the core's answer isn't plugin.iconSource's");
      return r.data;
    }, id, (reason) => {
      // Said once per plugin: why it shows the puzzle.
      if (iconsUnserved.has(id) || iconsUnserved.size >= 1000) return;
      iconsUnserved.add(id);
      log(`layers: no icon for ${id}: ${reason}`);
    }),
  });
  const ipcStats = ipcStatsOn({ env: process.env, flagFile: existsSync(join(home, "ipc-stats")) }) ? new IpcStats() : undefined;
  installIpc(runtime, {
    frameWatches,
    frameMetrics: (id, m) => runtime.setFrameMetrics(id, m),
    textFactor: textFactorOf,
    placesAgain: (again) => { placesAgain = again; },
    shellTabs: (id, tabs) => { shellTabCounts.set(id, tabs); },
    shellDimmed: (id, on) => {
      if (dimmedWindows.has(id) === on) return;
      if (on) dimmedWindows.add(id); else dimmedWindows.delete(id);
      // The shell's bell first, then the app's own away (or back): the window is never without one.
      tellNotices(id);
      placeBell(id);
      // A card that waited behind it is in view again, or gets its own if it isn't.
      if (!on) for (const card of sealed.pendingIds()) if (!isOwnChange(card) && cardArrived.has(card) && !fallbacks.isLive(card) && !buttonsInPlace(card) && fallbackHere(card)) void armFallback(card);
    },
    shellState: (id, state) => {
      const dialogBefore = shellStates.get(id)?.dialog;
      shellStates.set(id, state);
      if (state.tab.kind === "agent" && state.tab.id !== undefined) lastSession = state.tab.id;
      if (openedWaiting.length > 0) void placeOpened().catch((err: unknown) => log(`opened: ${why(err)}`));
      const destination = menuDestinations.get(id);
      if (destination) {
        menuDestinations.delete(id);
        sendMenuDestination(id, destination);
      }
      // A session window shows its session, or none while Settings is open over it: a change is reported at once.
      if (sessionWindows.entries().some((e) => !e.win.isDestroyed() && e.win.id === id) && dialogBefore !== state.dialog) void reportPresence();
      // Each shell hears which sessions are in windows of their own (one place at a time), whenever it says where it is.
      tellSessionWindows(id);
      tellNotices(id);
      tellFloating(id);
      // The window that shows a session at work with the screen is small meanwhile, whichever it shows now.
      const smallNow = smallWindows.get(id);
      if (smallNow !== undefined) runtime.rootPartMessage(id, { type: "small", on: smallNow.small });
      followScreenUse();
      // What the main window shows is its presence too (lane RT): a new tab is reported at once.
      if (mainWindow !== undefined && !mainWindow.isDestroyed() && id === mainWindow.id && presence.showingChanged(showingOf(state))) void reportPresence();
    },
    sessionWindow: (id, ask) => sessionWindowAsk(id, ask),
    kept: {
      here: (id, offer) => { keptReads.get(id)?.(); return keptWindows().here(keptNameOf(id), offer); },
      window: (id, state) => keptWindows().keepWindow(keptNameOf(id), state),
      box: (box, words, files, folder) => keptWindows().keepBox(box, words, files, folder),
      sent: (from, session, words, files) => {
        keptWindows().sentBox(session, words, files);
        for (const win of [mainWindow, sessionWindows.windowOf(session)]) {
          if (liveWin(win) && win.id !== from) runtime.shellMessage(win.id, { type: "draft-sent", session, words, files });
        }
      },
      file: (at) => { const path = "path" in at ? at.path : fileGrants.get(at.pluginId, at.token)?.path; return path === undefined ? undefined : keptWindows().placed(path); },
      files: (box) => keptWindows().files(box),
    },
    rootCommand: (_id, name) => {
      if (name === "join-computer") runtime.command(_id, "open-settings", { section: "devices", item: "setup-join" });
      if (name === "retry-engine") pair.retryNow();
      if (name === "day-settings" || name === "day-devices") runtime.command(_id, "open-settings", name === "day-devices" ? { section: "devices" } : {});
      if (name === "restart-normally") void restart(false);
      if (name === "restart-safe-mode") void restart(true);
    },
    rootCall: (id, name, params) => {
      // A root that loads begins with a window nothing dims; its shell says so again where something does.
      if (name === "page.current") { dimmedWindows.delete(id); if (cardDims.delete(id)) queueMicrotask(dimUnderCards); }
      return pageCall(name, params, pageDeps);
    },
    surface: (id, request) => steerSurface(id, request),
    surfaceEnvironment: (id) => surfaceEnvironment(id),
    open: (pluginId, target) => openFor(pluginId, target),
    // A part's link (checked: http or https, the person's press): the person's browser; a headless run opens nothing.
    privateChats: () => privateChats.known,
    openLink: (_pluginId, url) => { if (!quiet) void shell.openExternal(url); },
    // A part's word that the person used its view counts only after main saw their mouse-down there.
    viewFrame: (windowId, mount, name, bounds, used) => views.report(name, mount, windowId, bounds, used && bounds !== undefined && pointers.pressedIn(windowId, bounds)),
    menu: (id, items, point) => popupMenu(id, items, point),
    api: (pluginId, method, params) => layerLinks.call(pluginId, method, params).catch((err: unknown) => {
      // A refusal is a line in the app log (the method, never its params), so a dead button leaves a trace.
      if (err instanceof Error && /^a layer doesn't call /.test(err.message)) log(`layer: ${pluginId}: ${err.message.replace(/[^\w. -]/g, "").slice(0, 80)}`);
      throw err;
    }),
    // A part's gestured call spends only a press that landed in its own frame (F2, read 52).
    takeGesture: (windowId, frameId, arrived) => {
      const ok = sends.takeIn(windowId, frameId, arrived);
      // A frame looping on refused calls can't rotate the log away: five lines per frame in ten seconds, then the count.
      const said = ok ? undefined : refusalLines.check(`press:${frameId}`, String(windowId));
      if (said?.ok === true) log(`press: a call from frame ${frameId} found no press of its own (${sends.whyNot(windowId, frameId, arrived)}; the latest press: ${JSON.stringify(sends.pressFrames(windowId) ?? null)})${said.left > 0 ? ` (${said.left} like it left out)` : ""}`);
      return ok;
    },
    settleGesture: (windowId) => sends.settle(windowId),
    browserArea: (pluginId, mount, on) => {
      if (on) browserAreaFrames.add(pluginId, mount);
      else browserAreaFrames.gone(mount);
    },
    noteBrowserWatch: (watch) => { browserWatches.add(watch); },
    watchAgain: (params) => {
      const b = screenBack, p = (params ?? {}) as { computer?: unknown; display?: unknown };
      if (b === undefined || Date.now() > b.until || p.computer !== b.computer || p.display !== b.display) return false;
      screenBack = undefined;
      return true;
    },
    showsTab: (_windowId, mount, tab) => viewBindings.bound(mount) === tab,
    noteBrowserResult: (mount, method, params, result) => viewBindings.note(mount, method, params, result),
    treeRequest: async (method, params) => {
      // A first message's pictures and files, a piece at a time: main's own calls (start-calls.ts), which no part can name.
      const carries = method === "session.stageImage" || method === "session.putFile";
      if (JSON.stringify(params ?? null).length > (carries ? NDJSON_MAX_LINE_BYTES - 65_536 : LAYER_CALL_MAX)) throw new LayerError(carries ? "a picture or file is too large" : "the call is too large");
      const client = pair.client;
      if (client === undefined) throw new LayerError("MOSS Code isn't running");
      // A large repository's worktree takes a while to write, and GitHub's list or another environment a moment.
      if (method === "agent.start" || method === "session.branch") return client.request(method, params ?? {}, 5 * 60_000);
      // (`session.servers`: the engine gives Windows half a minute to say which programs listen, so the app waits longer than that.)
      if (method === "agent.repositories" || method === "session.sideChat" || method === "session.servers" || carries) return client.request(method, params ?? {}, 90_000);
      // Only our bundled Settings part can read settings.list. Include just the holder's
      // display information, keeping device IDs and the rest of the lease in main.
      if (method === "settings.list") {
        const [settings, answer] = await Promise.all([
          client.request<Record<string, unknown>>(method, params ?? {}, 30_000),
          client.request<{ lease: unknown }>("main.get", {}, 5_000).catch(() => undefined),
        ]);
        const parsed = LeaseView.safeParse(answer?.lease);
        if (!parsed.success) return settings;
        const { heldBy, state } = parsed.data;
        return { ...settings, botsRun: { heldBy, paused: state === "unreachable" } };
      }
      // A local agent can wait for its normal start card, then replay a long conversation.
      // A file that lies on another environment is got from there first.
      if (method === "session.replyFileOpen" || method === "library.open") return client.request(method, params ?? {}, 30 * 60_000);
      if (method === "agent.listOutside" || method === "agent.adoptOutside") return client.request(method, params ?? {}, 5 * 60_000);
      // An install or an update downloads (up to 30 minutes for a large one).
      return client.request(method, params ?? {}, method === "plugin.install" || method === "plugin.update" ? 30 * 60_000 : 30_000);
    },
    // The Plugins page's picker (tree-calls.ts `ui.pick`): main's own dialog over the window; a headless test-marked or
    // acceptance build takes the path the harness named instead (never in a release, which compiles both marks out; the
    // marker gate's TEST_ONLY_APP_STRINGS checks it).
    pick: async (windowId, kind, filters, use) => {
      // The preview opens no dialog of the system's (a window of its own only).
      if (preview) return undefined;
      if ((typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string") && headless) {
        const named = process.env.MOSS_TEST_PICK;
        // A `.pick` file names the folder at each pick, so one run picks several in turn (the harness rewrites it).
        const answer = named !== undefined && named.endsWith(".pick") ? (() => { try { return readFileSync(named, "utf8").split("\n")[0]!.trim(); } catch { return ""; } })() : named;
        if (answer !== undefined) return answer === "" ? undefined : answer;
      }
      const win = BrowserWindow.fromId(windowId);
      const options = { properties: kind === "folder" ? ["openDirectory" as const] : ["openFile" as const], ...(filters !== undefined && filters.length > 0 ? { filters: filters.map((f) => ({ name: f.name, extensions: [...f.extensions] })) } : {}) };
      const r = win !== null && !win.isDestroyed() ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
      return r.canceled ? undefined : r.filePaths[0];
    },
    grants: fileGrants,
    handedFiles: takeHandedFiles,
    handedFolder: (name) => (handedFolder?.name === name ? handedFolder.path : undefined),
    // A plugin page's `files.pickOpen/pickFolder/pickSave` (file-grants.ts): main's own dialog over the window. A headless
    // test-marked or acceptance build takes the paths the harness named (MOSS_TEST_PICK_FILES, a file of one path per
    // line, read at each pick; empty = cancel); a release compiles that out and always opens the real dialog.
    pickFiles: async (windowId, request) => {
      if ((typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string") && headless) {
        const named = process.env.MOSS_TEST_PICK_FILES;
        if (named !== undefined) {
          try {
            return answersFor(readFileSync(named, "utf8"), request.kind);
          } catch {
            return [];
          }
        }
      }
      // The UI smoke's own answer (an unpackaged headless run only, as the DNS probe's control is): the paths in a file, one per line.
      if (!app.isPackaged && headless && process.env.MOSS_SMOKE_PICK_FILES !== undefined) {
        try {
          return answersFor(readFileSync(process.env.MOSS_SMOKE_PICK_FILES, "utf8"), request.kind);
        } catch {
          return [];
        }
      }
      // A headless run (a test's, nobody at the screen) never opens a dialog: nothing may appear on the user's screen; nor does the preview.
      if (quiet) return [];
      const win = BrowserWindow.fromId(windowId);
      const parent = win !== null && !win.isDestroyed() ? win : undefined;
      const filters = request.filters?.map((f) => ({ name: f.name, extensions: [...f.extensions] }));
      if (request.kind === "save") {
        const options = { ...(request.suggestedName !== undefined ? { defaultPath: request.suggestedName } : {}), ...(filters !== undefined ? { filters } : {}) };
        const r = parent !== undefined ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options);
        return r.canceled || r.filePath === undefined || r.filePath === "" ? [] : [r.filePath];
      }
      const properties: ("openFile" | "openDirectory" | "multiSelections" | "createDirectory")[] = request.kind === "folder" ? ["openDirectory", "createDirectory"] : request.multiple ? ["openFile", "multiSelections"] : ["openFile"];
      const options = { properties, ...(filters !== undefined ? { filters } : {}) };
      const r = parent !== undefined ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
      return r.canceled ? [] : r.filePaths;
    },
    // The core keeps the record and refuses places no plugin may hold (`plugin.grant.add`, lane A's); a core without it
    // answers method-not-found and the pick still returns its token (the media URL needs only main's copy).
    registerGrant: async (grant) => {
      const client = pair.client;
      if (client === undefined) throw new Error("MOSS Code isn't running");
      try {
        await client.request("plugin.grant.add", { pluginId: grant.pluginId, token: grant.token, path: grant.path, kind: grant.kind, access: grant.access }, 10_000);
        return "ok";
      } catch (err) {
        if (err instanceof RpcCallError && err.code === -32601) return "unserved";
        throw err;
      }
    },
    // The Plugins page's `ui.secret` (checked a secret field by the door): the app's own key dialog, for that one key.
    openKey: async (target) => {
      if (corePage === "key" && keyTarget !== undefined) return false;
      // Each opening is its own session: the dialog's save and remove name it, and a stale one is refused.
      keyTarget = { target, session: randomUUID() };
      await openPage("key");
      return true;
    },
    // Settings' "Open the setup guide" (`app.openSetup`): the same page the app menu's item opens.
    openGuide: async () => { await openPage("welcome"); },
    showSession: (session) => openFromAnywhere({ session }),
    news: updateNews,
    appUpdate: updateRow,
    // Settings raising an environment's level to Fully automatic (`settings.set`, the settings list), or the composer its session's
    // (`session.setLevel`): main's own question, a
    // native dialog over the window that the page can't draw or answer; only a yes sends the engine `confirmed`. A headless
    // run has no one to ask: no.
    confirmFullyAutomatic: askFullyAutomatic,
    terminalInput: (windowId, frameId, pluginId, terminalId, input) => terminalInput(windowId, frameId, pluginId, terminalId, input),
    // The sealed path (E-M3): the frame's own channel; the click's are the frame's own gates (IOv2, the trusted press,
    // the hour it stood visible), and here the app signs with the answer key over the card's id and hash and takes the
    // core's answer. The computer-use gate runs here in the main process, on both this button path and the fallback
    // (B3): fail closed — anything the core can't answer about it, the answer is refused.
    sealedAnswer: async (token, option, senderKey, children, press, given) => {
      // A press counts only if the visibility report that FOLLOWS it (a new observer the page made at the press) says the button
      // showed whole and uncovered: a cover drawn a moment before the press is in that report, while the page's last timer-driven
      // verdict (up to ~200 ms old and longer when the renderer is starved) is not. Taken first, so a refused answer spends it.
      const fresh = sealed.takeFresh(token, press);
      // A pointer press whose point was never learned (its "received" came more than 2 s after the mouse-down) can't be cover-checked: refused,
      // never taken for a keyboard press (press-point.ts).
      // A test build's presses come from a DevTools connection the harness holds (or main's own dispatchers, which say their point):
      // `before-mouse-event` sees none of them, and the same gate that lets that input in lets it have no point (never a packaged app).
      const noPoint = fresh === "ok" && !((typeof __MOSS_TEST_BUILD__ === "string" && headless) || sealedInputAllowed({ packaged: app.isPackaged, headless })) && pressPoints.lacksPoint(token, press);
      if (fresh !== "ok" || noPoint) {
        log(`sealed: answer refused (${noPoint ? "the press's pointer point wasn't known" : fresh === "covered" ? "the button was covered or not shown at the press" : fresh === "late" ? "the page's visibility report didn't come in time" : `no visibility report came with the press${sealed.noneWhy !== undefined ? ` (${sealed.noneWhy})` : ""}`})`);
        // Most often the button wasn't laid out yet (it had only just been drawn): nothing is wrong with it, and the page says to
        // press again (`again`), never that the answer failed.
        return { accepted: false, again: true, reason: !noPoint && fresh === "covered" ? NOT_SHOWN_REASON : NOT_CHECKED_REASON };
      }
      // One place at a time (lane RT): a press is taken only where the engine's router placed the card (the island's frame
      // for a card on the island, the window's for one in the window). The app's own card page (the window's strip, or the
      // safety net's fallback card) is the core's own sealed card in this program and answers wherever the card is: a strip
      // that is closing as the card moves to the island is still the card's own page under the pointer.
      // A focus this program hasn't reported yet is reported first, so the placement read is the one the press was made in.
      const from = sealed.windowOf(token);
      const cardOfPress = sealed.cardOf(token);
      // A press from a window that has closed since (a surface that went away as the press was made) is taken for nothing: the
      // card was placed again, and its buttons are where it is now.
      if (!pressWindowIsOpen(from, (id) => { const w = BrowserWindow.fromId(id); return w !== null && !w.isDestroyed(); })) {
        log(`sealed: answer refused (a press from a window that has closed)`);
        return { accepted: false, reason: "this card's place has closed; it is shown where it is now" };
      }
      await presenceIfStale();
      const source: PressSource = [...surfaces.values()].some((s) => !s.win.isDestroyed() && s.win.id === from && s.cards) ? "island"
        : sealed.elementOf(token) === OWN_ELEMENT && sealed.windowOf(token) === undefined ? "fallback" : "window";
      const placed = cardOfPress === undefined ? undefined : enginePlaces.get(cardOfPress);
      // lane HS (B1): the app's own card takes a press only in the program the placement names.
      if (!pressMayBeTaken({ from: source, placed, front: mainWindowFront(mainState()), window: windowNameOf(from) ?? MAIN_WINDOW }) || (source === "fallback" && !fallbackMayDraw(placed, cardsHere()))) {
        const refusal = pressRefusal(source, placed);
        log(refusal.log);
        return { accepted: false, reason: refusal.reason };
      }
      // R12 (lane RT): no window of any app lies over the button, read from the OS's own window list (overlap.ts).
      const cover = osCoverOf(sealed.pressWindowOf(token), pressPoints.pointOf(token, press));
      if (cover !== undefined) {
        log(`sealed: answer refused (a window lies over the button: ${cover.advice})`);
        return { accepted: false, covered: cover.name, reason: cover.advice };
      }
      // A part's own approve on a card that has boxes (the island's button, a plugin page's) answers nothing: it brings MOSS Code's own card,
      // which draws the boxes, forward, and the person answers it there (the fallback card, armed for it, or the window's own place).
      if (cardOfPress !== undefined && sealed.needsReview(token, option)) {
        log(`sealed: review opened for ${cardOfPress}`);
        if (!headless) void openMainWindow();
        if (isOwnChange(cardOfPress)) void runtime.onCardPage?.(cardOfPress); else void armFallback(cardOfPress, true);
        return { accepted: false, opened: true, reason: "opened in MOSS's window" };
      }
      const key = answerKeyValue;
      if (key === undefined) { log(`sealed: answer refused (no answer key)`); return { accepted: false, reason: "the answer key isn't there" }; }
      const client = pair.client;
      if (client === undefined) { log(`sealed: answer refused (no client)`); return { accepted: false, reason: "MOSS Code isn't running" }; }
      // Computer use driving this computer refuses the press too (B3): the core reads it at `card.answer` itself, in the same
      // step that takes the answer (lane RT). A round trip from here first (a 3 s `computer.acting`) was refused under load
      // with "computer-use check failed", the person's press spent on a check that couldn't run.
      const option_ = option ?? sealed.optionOf(token);
      if (option_ === undefined) { log(`sealed: answer refused (no option)`); return { accepted: false, reason: "no option named" }; }
      // The key that signs the answer is registered first, or the answer isn't sent (the core could only refuse it, and
      // the press would be lost): this connection's registration, tried again now if it is waiting. The button keeps
      // its channel and answers again.
      const reg = keyRegistration;
      const ready = reg === undefined ? undefined : await reg.ready(PRESS_REGISTER_WAIT_MS);
      if (ready === undefined || !("registered" in ready)) {
        const why = ready === undefined ? "no connection registered it" : "refused" in ready ? ready.refused : ready.again;
        log(`sealed: answer held back (this desktop's answer key isn't registered: ${why.slice(0, 160)})`);
        // A fault that persisted (the core's answers told nothing, 5 in a row): reconnecting starts a fresh registration.
        if (ready !== undefined && "refused" in ready && ready.fault === true) return { accepted: false, key: "fault", reason: `MOSS couldn't take this desktop's answer key (${why.slice(0, 120)})` };
        // A different key already held for this desktop: trying again can't help, and the card says so (`key`).
        if (ready !== undefined && "refused" in ready) return { accepted: false, key: "changed", reason: `this desktop's answer key isn't the one MOSS holds for it (${why.slice(0, 120)})` };
        return { accepted: false, reason: "this desktop's answer key isn't registered yet" };
      }
      // The menu's "Allow and switch to ...": the same answer, and the session's next higher level with it. Fully automatic asks first, in main's own
      // question, and a no there answers nothing.
      const step = sealed.lookOf(token) === "next" ? runtime.nextLevels.get(cardOfPress ?? "") : undefined;
      const session = cardOfPress === undefined ? undefined : sealed.get(cardOfPress)?.session;
      if (sealed.lookOf(token) === "next" && (step === undefined || session === undefined)) return { accepted: false, again: true, reason: NOT_CHECKED_REASON };
      if (step?.level === "automatic" && !(await askFullyAutomatic(from ?? 0, { environment: "", self: true, choice: "Fully automatic", session: true }))) return { accepted: false, again: true, reason: "Nothing was changed." };
      // What the person wrote to go with it reaches the agent as their message, just before the answer lets it go on: so it has both at once, for a yes
      // and for a no (the agents' own protocol carries no words with an answer). It waits its turn where an agent takes none mid-turn.
      const note = cardOfPress === undefined ? undefined : cardNotes.get(cardOfPress);
      if (note !== undefined && session !== undefined) {
        const went = await client.request("user.send", { to: { session }, text: note, clientMessageId: randomUUID() }, 15_000).then(() => true, (err: unknown) => { log(`card: the note for ${cardOfPress} wasn't taken (${why(err)})`); return false; });
        if (!went) return { accepted: false, again: true, reason: "Your note couldn't be sent, so nothing was answered." };
        cardNotes.drop(cardOfPress!);
        log(`card: the note for ${cardOfPress} went with the answer`);
      }
      // lane HS: the host's proof names its program (card-answer/3).
      const out = sealed.buildAnswer(token, option_, children, senderKey, key, signedDevice ?? "", undefined, program === "host" ? "host" : undefined);
      if ("error" in out) { log(`sealed: answer refused (${out.error})`); return { accepted: false, reason: out.error }; }
      disarmFallback(out.card.id); // a part's own button answered first: the fallback's timer is gone.
      // The password goes first, by its own door: only a right one lets the answer go.
      if (given !== undefined) {
        const taken = await client.request<{ ok: boolean; say?: string }>("unlock.enter", { card: out.card.id, ...given }, 40_000).catch(() => ({ ok: false, say: "The password couldn't be sent. Try again." }));
        if (!taken.ok) {
          sealed.confirmedAnswer(out.card.id, false);
          if (sealed.isPending(out.card.id) && fallbacks.get(out.card.id)?.win === undefined) void armFallback(out.card.id);
          log("sealed: the password wasn't taken");
          return { accepted: false, say: taken.say ?? "The password wasn't taken. Try again." };
        }
      }
      const r = await client.request<{ accepted: boolean; reason?: string }>("card.answer", { id: out.card.id, hash: out.card.hash, option: option_, proof: out.proof, ...(out.kids !== undefined ? { children: out.kids } : {}) }, 15_000).catch((err: unknown) => ({ accepted: false, reason: err instanceof Error ? err.message.slice(0, 200) : "refused" }));
      if (r.accepted !== true) {
        sealed.confirmedAnswer(out.card.id, false);
        // The press disarmed the card's fallback and the buttons stopped showing while the answer was out (the fallback stays
        // down for a card being answered): a refused answer with no part showing both buttons starts the 2 s again.
        if (sealed.isPending(out.card.id) && !buttonsInPlace(out.card.id) && fallbacks.get(out.card.id)?.win === undefined) void armFallback(out.card.id);
        if (r.reason === "computer use is acting right now") log(`sealed: answer refused (computer use acting)`);
        log(`sealed: core refused answer (${typeof r.reason === "string" ? r.reason.slice(0, 120) : "no reason"})`);
        return { accepted: false, ...(typeof r.reason === "string" ? { reason: r.reason.slice(0, 200) } : {}) };
      }
      sealed.confirmedAnswer(out.card.id, true);
      log(`sealed: answer accepted for ${out.card.id}`);
      if (step !== undefined && session !== undefined) void client.request("session.setLevel", { id: session, level: step.level, ...(step.level === "automatic" ? { confirmed: true } : {}) }, 15_000)
        .then(() => log(`card: the session of ${out.card.id} is at ${step.level}`), (err: unknown) => log(`card: the session of ${out.card.id} keeps its level (${why(err)})`));
      return { accepted: true };
    },
    // A sealed frame's page reports its own visibility (IOv2). When a card's approve and deny buttons both show,
    // the fallback's timer is disarmed (§5.5: only show the fallback when no plugin has both buttons visible within
    // 2 s). When either stops being visible, the timer starts again.
    sealedVisible: (token: string, visible: boolean, terms?: unknown) => {
      sealed.markVisible(token, visible === true);
      const cardId = sealed.cardOf(token);
      if (cardId === undefined) return;
      // Each change of a frame's own visibility verdict, once (ids and the surface's name only): what armed a fallback card, or kept
      // a press from being ready, is then in the log, not a guess.
      // A button frame never seen visible says the terms its page read (numbers only), at every report, and once more on the first that says
      // visible; at most 6 a token (5 before it shows, the 6th is the first visible). Read before `sealedEverSeen` takes the token.
      const element = sealed.elementOf(token);
      if (element?.startsWith("button:") === true && !sealedEverSeen.has(token)) {
        const n = sealedTermsLogged.get(token) ?? 0;
        const text = sealedTermsText(terms);
        if (text !== undefined && (visible === true ? n < 6 : n < 5)) {
          sealedTermsLogged.set(token, n + 1);
          if (sealedTermsLogged.size > 256) sealedTermsLogged.delete(sealedTermsLogged.keys().next().value!);
          log(`sealed: ${cardId} ${element} reads in ${surfaceName(sealed.windowOf(token))}: ${text}`);
        }
      }
      if (hasRoom(terms)) {
        sealedHasRoom.add(token);
        if (sealedHasRoom.size > 512) sealedHasRoom.delete(sealedHasRoom.values().next().value!);
      }
      if (visible === true) {
        sealedEverSeen.add(token);
        if (sealedEverSeen.size > 512) sealedEverSeen.delete(sealedEverSeen.values().next().value!);
      }
      if (sealedSeen.get(token) !== (visible === true)) {
        sealedSeen.set(token, visible === true);
        if (sealedSeen.size > 256) sealedSeen.delete(sealedSeen.keys().next().value!);
        log(`sealed: ${cardId} ${sealed.elementOf(token) ?? "?"} ${visible === true ? "visible" : "not visible"} in ${surfaceName(sealed.windowOf(token))}`);
      }
      if (visible === true && sealed.elementOf(token)?.startsWith("button:") === true) noteStep(cardId, sealed.windowOf(token), "a button visible");
      if (visible === true) noteBothVisible(cardId, sealed.windowOf(token));
      const own = fallbacks.get(cardId);
      const fallbackOpen = own?.win !== undefined && !own.win.isDestroyed();
      const step = fallbackOnVisibility({ visible: visible === true, bothVisible: buttonsInPlace(cardId), fallbackOpen, answering: sealed.isAnswering(cardId) });
      if (step === "disarm") disarmFallback(cardId);
      else if (step === "arm" && sealed.get(cardId) !== undefined) {
        // A page says "not visible" at every change of what it reads, not only the first (a cover moving across the button reports
        // again and again): a timer that runs is kept, or a covering plugin could hold the card's own card back for good.
        if (!fallbacks.isLive(cardId)) log(`card: ${cardId} fallback timer armed (a button stopped showing in ${surfaceName(sealed.windowOf(token))})`);
        void armFallback(cardId, true);
      }
    },
    // The report a press asked for: logged with how long the page took to get it, so a limit that is too short shows in the log.
    sealedFresh: (token: string, seen: boolean, ms: number, press: PressRef) => {
      // A test build can drop the report, to prove an answer with no report refuses (never in a packaged app).
      if (SMOKE_DROP_FRESH && !app.isPackaged) return;
      // No reading within the page's limit is "late" (the page was too busy to read the button), never "covered".
      sealed.noteFresh(token, press, seen, !seen && ms >= FRESH_LIMIT_MS);
      const cardId = sealed.cardOf(token);
      if (cardId === undefined) return;
      log(`sealed: press on ${cardId} ${sealed.elementOf(token) ?? "?"} in ${surfaceName(sealed.windowOf(token))}: fresh report ${seen ? "uncovered" : ms >= FRESH_LIMIT_MS ? "none in time" : "covered"} after ${ms} ms`);
    },
    // A press the sealed page saw (a word, never a text): every one is in the log with its card, the surface and what came of it.
    sealedPress: (token: string, what: string, press?: PressRef, senderWindow?: number) => {
      const cardId = sealed.cardOf(token);
      if (cardId === undefined) return;
      // The page's "received" opens the numbered press its report and its answer must carry (press-bound.ts).
      if (what === "received" && press !== undefined && sealed.notePress(token, press) === "ok") {
        // A card's own page (the fallback's) is minted for no window: the sender's own window is bound to the token here, once.
        if (senderWindow !== undefined) sealed.bindPressWindow(token, senderWindow);
        const wid = sealed.pressWindowOf(token);
        pressPoints.save(token, press, pressDownFor(wid, windowDowns), Date.now());
      }
      // A sealed page heard the press: it isn't a missed one (sealed-miss.ts).
      const pressedIn = sealed.windowOf(token);
      if (pressedIn !== undefined) missWatch.heard(pressedIn);
      else for (const w of BrowserWindow.getAllWindows()) missWatch.heard(w.id);
      log(`sealed: press on ${cardId} ${sealed.elementOf(token) ?? "?"} in ${surfaceName(sealed.windowOf(token))}: ${what}`);
    },
    // The key that allows a card: only the press this process saw come to that very frame, and only that card's button with the key's caps, showing
    // in that window. The button's own page then answers, by the same checks as for a click.
    cardKey: (windowId, cardId, frameId) => {
      const nothing = (said: string): false => { log(`sealed: the key for ${cardId} did nothing (${said})`); return false; };
      if (!cardKeys.take(windowId, frameId)) return nothing("no press seen in that frame");
      const token = sealed.keyButton(cardId, windowId);
      const win = BrowserWindow.fromId(windowId);
      if (token === undefined || win === null || win.isDestroyed()) return nothing("its button isn't showing");
      const page = win.webContents.mainFrame.framesInSubtree.find((f) => !f.detached && isCardFrame(f.url) && new URL(f.url).searchParams.get("token") === token);
      if (page === undefined) return nothing("its button's page is gone");
      log(`sealed: the key for ${cardId}`);
      page.send("moss:sealed-key");
      return true;
    },
    cardNote: (cardId, text) => {
      const can = sealed.get(cardId)?.session !== undefined && sealed.isPending(cardId);
      if (can) cardNotes.set(cardId, text);
      else log(`card: a note for ${cardId} wasn't kept (the card asks no more, or no session asks it)`);
      return can;
    },
    readStep: async (cardId) => {
      const card = sealed.get(cardId);
      const command = (card?.fields as { command?: { code?: unknown } } | undefined)?.command?.code;
      const client = pair.client;
      if (runtime.steps.has(cardId) || card?.session === undefined || typeof command !== "string" || client === undefined) return;
      const r = await client.request<{ events?: { type?: string; argsJson?: string }[] }>("session.history", { id: card.session, limit: 60 }, 5_000).catch(() => undefined);
      const words = stepOf(command, r?.events ?? []);
      if (runtime.steps.size > 200) runtime.steps.delete(runtime.steps.keys().next().value!);
      if (words !== undefined) runtime.steps.set(cardId, words);
    },
    readNextLevel: async (cardId) => {
      runtime.nextLevels.delete(cardId);
      const card = sealed.get(cardId);
      const client = pair.client;
      if (card?.session === undefined || card.bot !== undefined || client === undefined) return;
      const [s, c] = await Promise.all([
        client.request<{ session?: { kind?: string; bot?: string; computer?: string; level?: string } }>("session.get", { id: card.session }, 5_000),
        client.request<{ computers?: { name?: string; level?: string }[] }>("computer.list", {}, 5_000),
      ]).catch(() => [undefined, undefined] as const);
      if (s?.session?.kind !== "coding" || s.session.bot !== undefined) return;
      const next = nextLevel(s.session.level ?? c?.computers?.find((x) => x.name === s.session!.computer)?.level);
      if (next !== undefined) runtime.nextLevels.set(cardId, next);
    },
    // The app's own card page says how tall it is: its window fits it, within a sane range, from the top where it stands.
    // The Review on the app's own card page: the core's `plugin.review` for the card that page shows (its `own` token),
    // read back to that page alone, as text.
    sealedReview: async (token: string, peek: boolean) => {
      const cardId = sealed.cardOf(token);
      const client = pair.client, here = cardId !== undefined && sealed.elementOf(token) === "own";
      const ask = !here || client === undefined ? undefined : () => client.request<{ state: string; report?: string; why?: string; model?: string }>("plugin.review", { card: cardId, ...(peek ? { peek: true } : {}) }, 15_000);
      return reviewAnswer(peek, ask, { none: here ? "MOSS Code isn't running." : "This card can't be reviewed here.", failed: (err) => (err instanceof Error ? err.message.slice(0, 300) : "The review couldn't start.") });
    },
    sealedSize: (token: string, height: number) => {
      for (const [cardId, own] of fallbacks.entries()) {
        if (own.token !== token || own.win === undefined || own.win.isDestroyed()) continue;
        fitFallback(cardId, own.win, height);
      }
    },
    userSend: async (windowId, to, message, active, frameId) => {
      // Everything that can be refused is refused first, so a refused call spends nobody's gesture. Each refusal says why in
      // the app's log (the reason only, never the words) and reaches the person as the error the sender shows.
      const refuse = (reason: string, say = reason): never => {
        const said = refusalLines.check(`send:${frameId}`, String(windowId));
        if (said.ok) log(`send: refused (${reason})${said.left > 0 ? ` (${said.left} like it left out)` : ""}`);
        throw new LayerError(say);
      };
      const target = sendTarget(to);
      if (target === undefined) return refuse("not a place the user's words go");
      const images = sendImages(message.images, "session" in target ? SESSION_PICTURES_MAX : undefined);
      if ("error" in images) return refuse(`images: ${images.error}`, images.error);
      // Files go to a coding session, as with its first message; a bot's are the ones the person picked in the app's own dialog.
      const files = sentFiles(message.files);
      if ("error" in files) return refuse("files that can't go", `${ENGINE_SAID}${files.error}`);
      if (files.length > 0 && !("session" in target)) return refuse("files go to a coding session only");
      const client = pair.client;
      if (client === undefined) return refuse("MOSS Code isn't running");
      // One key press or click that came to THIS frame (its own activation) and that the main process saw come to the
      // window covers one send (§5.5).
      // A hold that ended (hold-to-talk) lets this frame send once within 30 s of the release, its activation long gone; any other
      // send is the one second after a press, in the frame's own activation. A refused call spends nobody's allowance or gesture.
      if (!sends.takeRelease(windowId, frameId)) {
        if (!active) return refuse("the frame reported no user activation", "the user's words go only right after their own key press or click");
        // The press must have landed in THIS frame (F2, read 52): a press in another frame of the window is not this sender's.
        const arrived = Date.now();
        await sends.settle(windowId);
        if (!sends.takeIn(windowId, frameId, arrived)) return refuse(`the main process saw no key press or click land in this frame just before (${sends.whyNot(windowId, frameId, arrived)})`, "the user's words go only right after their own key press or click");
      }
      // A refusal of the engine's with a sentence for the person reaches the composer as that sentence, marked (ui/engine-send.ts).
      // More pictures than its one call carries go as files do, each on its own.
      if ((files.length > 0 || !fitsOneCall(images, message.text)) && "session" in target) return requestSendWith(client, target.session, message.text, images, files, log, why, message.wait === true);
      return requestUserSend(client, { to: target, text: message.text, ...(message.wait === true && "session" in target ? { wait: true } : {}), ...(images.length > 0 ? { images } : {}), clientMessageId: randomUUID() }, log, why);
    },
    // A talk to one session: the same gate as one send (a press the main process saw land in that very frame), and the engine keeps it from there.
    talk: async (windowId, plugin, to, active, frameId) => {
      const refuse = (reason: string, say = reason): never => {
        const said = refusalLines.check(`talk:${frameId}`, String(windowId));
        if (said.ok) log(`talk: refused (${reason})${said.left > 0 ? ` (${said.left} like it left out)` : ""}`);
        throw new LayerError(say);
      };
      const target = sendTarget({ session: to.session });
      if (target === undefined || !("session" in target)) return refuse("not a session");
      const client = pair.client;
      if (client === undefined) return refuse("MOSS Code isn't running");
      if (!active) return refuse("the frame reported no user activation", "a talk opens only right after your own key press or click");
      const arrived = Date.now();
      await sends.settle(windowId);
      if (!sends.takeIn(windowId, frameId, arrived)) return refuse(`the main process saw no key press or click land in this frame just before (${sends.whyNot(windowId, frameId, arrived)})`, "a talk opens only right after your own key press or click");
      return requestTalk(client, { session: target.session, ...(typeof to.environment === "string" ? { environment: to.environment } : {}), plugin, window: String(windowId) }, log, why);
    },
    windowDrag: (windowId, shell) => {
      const win = BrowserWindow.fromId(windowId);
      if (win === null || win.isDestroyed() || win.isFullScreen() || win.isMaximized()) return;
      const [x, y] = win.getPosition();
      const r = windowDrags.start(windowId, { shell, titleHeight: TITLE_BAR_HEIGHT * textFactorOf(windowId), cardPending: sealed.anyPending(), window: { x: x ?? 0, y: y ?? 0 } });
      if (!r.ok) { log(`window: a drag was refused (${r.why})`); return; }
      // The pointer may be past the press already: the window catches up now, not at the next move.
      const cursor = cursorPoint(windowId);
      if (cursor !== undefined) dragMove(windowId, cursor);
      log(`window: a drag began (window at ${x ?? 0}, ${y ?? 0}; cursor at ${cursorPoint(windowId)?.x ?? "?"}, ${cursorPoint(windowId)?.y ?? "?"})`);
    },
    activeSession: (windowId, session) => {
      activeSessions.set(windowId, session);
    },
    webFrame: (windowId, mount, web, bounds) => {
      const spec = webSpec(web.web);
      if (spec === undefined) {
        log(`web: ${web.plugin.id}'s page isn't one the app shows (a URL or a page in its folder, and a partition)`);
        return;
      }
      void webViews.place(windowId, mount, web.plugin, spec, bounds).catch((err) => log(`web: ${why(err)}`));
    },
    // An MCP Apps page's view: the engine reads the page and answers its messages (`mcpApp.*`, the window's own door).
    appFrame: (windowId, key, call, bounds, note, larger) => webViews.placeApp(windowId, key, call, bounds, note, larger),
    appKnown: (key) => webViews.appKnown(key),
    appGone: (key) => webViews.dropApp(key),
  }, log, ipcStats);
  startCensus(runtime, { stop: stopLayer, stopped: stoppedLayers, endPage, ...(smokeSilentMs > 0 ? { silentMs: smokeSilentMs, intervalMs: 1_000 } : {}) }, log);
  // Asked for (`MOSS_IPC_STATS=1`, or an `ipc-stats` file in the home): every five seconds, in this log, what crossed and what each process cost (counts, no payloads).
  if (ipcStats !== undefined) log("ipc: counters on (every 5 s: messages by channel, CPU by process; no payloads)");
  if (ipcStats !== undefined) startIpcStats(ipcStats, cpuMeter(() => app.getAppMetrics().map((m) => ({ pid: m.pid, type: m.type, ...(m.cpu.cumulativeCPUUsage !== undefined ? { seconds: m.cpu.cumulativeCPUUsage } : {}) }))), log);
  // The source acceptance build's own run may fix the appearance for its renders (this process only; never the OS's).
  if (typeof __MOSS_ACCEPTANCE_BUILD__ === "string" && headless && (process.env.MOSS_ACCEPT_APPEARANCE === "light" || process.env.MOSS_ACCEPT_APPEARANCE === "dark")) nativeTheme.themeSource = process.env.MOSS_ACCEPT_APPEARANCE;
  // The acceptance run's pictures in dark and light (a headless test-marked or acceptance build only, compiled out of a
  // release; the marker gate's TEST_ONLY_APP_STRINGS checks it): the window's scheme from a file the harness writes.
  // While it says "dark" or "light" it wins over the core's Theme choice (applyThemeSource yields to it); anything else
  // ("system", empty, no file) lets go, and the core's choice applies again.
  if ((typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string") && headless && process.env.MOSS_TEST_APPEARANCE_FILE) {
    const file = process.env.MOSS_TEST_APPEARANCE_FILE;
    const follow = () => {
      let v = "";
      try {
        v = readFileSync(file, "utf8").trim();
      } catch {
        // Not written yet.
      }
      testThemeOverride = v === "dark" || v === "light" ? v : undefined;
      applyThemeSource(coreThemeSource);
    };
    follow();
    watchFile(file, { interval: 250 }, follow);
  }
  // The acceptance run's key press (a headless test-marked or acceptance build only, compiled out of a release; the marker
  // gate's TEST_ONLY_APP_STRINGS checks it): a key chord from a file the harness writes, `{ n, key, modifiers, type? }`, pressed
  // in the main window with `sendInputEvent`, the one way a synthesized press reaches the window's before-input-event
  // (CDP key events don't). Each new `n` is one press: down and up, or with `type` only its `down`, a `repeat` (a held key's
  // auto-repeat) or its `up` (a held key binding's hold, its repeats and its release, one event each).
  if ((typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string") && headless && process.env.MOSS_TEST_KEY_FILE) {
    const file = process.env.MOSS_TEST_KEY_FILE;
    let last = 0;
    watchFile(file, { interval: 250 }, () => {
      try {
        const v = JSON.parse(readFileSync(file, "utf8")) as { n?: unknown; key?: unknown; modifiers?: unknown; type?: unknown };
        if (typeof v.n !== "number" || v.n <= last || typeof v.key !== "string" || !Array.isArray(v.modifiers)) return;
        last = v.n;
        const modifiers = v.modifiers.filter((m): m is "shift" | "control" | "alt" | "meta" => m === "shift" || m === "control" || m === "alt" || m === "meta");
        const w = mainWindow;
        if (w === undefined || w.isDestroyed()) return;
        const one = v.type === "down" || v.type === "repeat" || v.type === "up" ? v.type : undefined;
        if (one === undefined) for (const type of ["keyDown", "keyUp"] as const) w.webContents.sendInputEvent({ type, keyCode: v.key, modifiers });
        else w.webContents.sendInputEvent({ type: one === "up" ? "keyUp" : "keyDown", keyCode: v.key, modifiers: one === "repeat" ? [...modifiers, "isautorepeat" as const] : modifiers });
        log(`keys: ${one === undefined ? "pressed" : one === "down" ? "put down" : one === "repeat" ? "repeated" : "let go of"} ${[...modifiers, v.key].join("+")} in the window`);
      } catch {
        // Not written yet.
      }
    });
  }
  // The acceptance run's narrow window (row 40; a headless test-marked or acceptance build only, compiled out of a
  // release; the marker gate's TEST_ONLY_APP_STRINGS checks it): the main window's real content size from a file the
  // harness writes, "<width>x<height>", the window itself resized as a person's drag would; anything else puts back the
  // size it had before the first one.
  if ((typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string") && headless && process.env.MOSS_TEST_WINDOW_SIZE_FILE) {
    const file = process.env.MOSS_TEST_WINDOW_SIZE_FILE;
    let before: [number, number] | undefined;
    const follow = () => {
      let v = "";
      try {
        v = readFileSync(file, "utf8").trim();
      } catch {
        // Not written yet.
      }
      const win = mainWindow;
      if (win === undefined || win.isDestroyed()) return;
      const m = /^(\d{3,4})x(\d{3,4})$/.exec(v);
      if (m !== null) {
        before ??= win.getContentSize() as [number, number];
        win.setContentSize(Number(m[1]), Number(m[2]));
        log(`window: the test's size ${m[1]}x${m[2]}`);
      } else if (before !== undefined) {
        win.setContentSize(before[0], before[1]);
        before = undefined;
        log("window: the test's size let go");
      }
    };
    watchFile(file, { interval: 100 }, follow);
    // The narrow card's diagnosis (row 42): every 2 s, each process's CPU since the last reading (by pid and type) and,
    // when it changes, which process draws which window's frames (origins only, never a URL's path or query).
    startProcessDiag();
  }
  // The host idle row (a headless test-marked or acceptance build only, compiled out of a release; the marker gate's
  // TEST_ONLY_APP_STRINGS checks it): what a lid opening does to a running program, played from a file the harness appends to, one
  // line per change, "<n> <command> [json]" with n counting up. `display {"bounds":…,"workArea":…,"notch":…}` puts the surfaces' display there,
  // its camera housing (display-local, as the screen add-on reports one) with it,
  // (`surfaceDisplay`) and emits the screen's `display-metrics-changed`; `display-removed`, `display-added` and
  // `display-metrics-changed` emit those events, `suspend`, `resume` and `unlock-screen` the power monitor's; `front` and `back` are
  // the engine's word that a window is or is no longer in front (the host's island steps aside and comes back). Each is emitted on
  // the real module, so every listener the program has runs as it would.
  // The app's own tests (run from the sources, headless): once the named file is there, the system ends the session as it does on this one: it says so, then has
  // the app quit. (Linux needs none: there it is a signal.)
  if (!app.isPackaged && headless && process.env.MOSS_SMOKE_SYSTEM_ENDS !== undefined) {
    const file = process.env.MOSS_SMOKE_SYSTEM_ENDS;
    const wait = setInterval(() => {
      if (!existsSync(file)) return;
      clearInterval(wait);
      if (process.platform === "win32") (BrowserWindow.getAllWindows()[0] as unknown as NodeJS.EventEmitter | undefined)?.emit("session-end");
      else (powerMonitor as unknown as NodeJS.EventEmitter).emit("shutdown");
      app.quit();
    }, 100);
  }
  // The quit seam (test and acceptance builds, headless): a file the harness writes `cancel` or `quit` to asks for one Quit with that answer
  // to the unsaved-work question (a Keep open or a Quit anyway press); the app's log says what it asked and what came of it.
  if ((typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string") && headless && process.env.MOSS_TEST_QUIT_FILE) {
    const file = process.env.MOSS_TEST_QUIT_FILE;
    let last = "";
    watchFile(file, { interval: 100 }, () => {
      let text = "";
      try { text = readFileSync(file, "utf8").trim(); } catch { return; }
      if (text === last || (text !== "cancel" && text !== "quit")) return;
      last = text;
      testQuitAnswer = text;
      log(`test: quit seam asks for a Quit (${text})`);
      void requestQuit("menu").finally(() => { testQuitAnswer = undefined; });
    });
  }
  if ((typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string") && headless && process.env.MOSS_TEST_SCREEN_FILE) {
    const file = process.env.MOSS_TEST_SCREEN_FILE;
    let seen = 0;
    const emitOn = (target: unknown, event: string, ...rest: unknown[]) => (target as NodeJS.EventEmitter).emit(event, ...rest);
    watchFile(file, { interval: 100 }, () => {
      let text = "";
      try { text = readFileSync(file, "utf8"); } catch { return; }
      for (const line of text.split("\n")) {
        const m = /^(\d+) ([a-z-]+)(?: (.*))?$/.exec(line.trim());
        if (m === null || Number(m[1]) <= seen) continue;
        seen = Number(m[1]);
        const command = m[2]!;
        const real = screen.getPrimaryDisplay();
        if (command === "display") {
          try {
            const d = JSON.parse(m[3] ?? "{}") as { bounds?: Electron.Rectangle; workArea?: Electron.Rectangle; notch?: Rect | null };
            testDisplay = d.bounds !== undefined && d.workArea !== undefined ? { bounds: d.bounds, workArea: d.workArea, notch: d.notch ?? null } : undefined;
          } catch { testDisplay = undefined; }
          emitOn(screen, "display-metrics-changed", {}, real, ["bounds", "workArea"]);
        } else if (command === "display-removed" || command === "display-added") emitOn(screen, command, {}, real);
        else if (command === "display-metrics-changed") emitOn(screen, command, {}, real, ["scaleFactor"]);
        else if (command === "suspend" || command === "resume" || command === "unlock-screen") emitOn(powerMonitor, command);
        else if ((command === "front" || command === "back") && program === "host") hostDeps().front?.(command === "front");
        // The owner's Quit, as the Quit menu runs it (the engine told, the windows closed): Windows has no SIGTERM an app can answer, so a test's quit is a line here.
        else if (command === "quit") void requestQuit("menu");
        // A notification as the engine asks for one, and the person's press on one this run kept instead of showing it (`notifications`).
        else if (command === "notify") { const asked = JSON.parse(m[3] ?? "{}") as Parameters<typeof notifications.notify>[0]; rememberAbout(asked.id, asked.session); notifications.notify(asked, front()); }
        else if (command === "notify-click") {
          const press = heldNotifications.get(m[3] ?? "");
          heldNotifications.delete(m[3] ?? "");
          log(`test: notification ${m[3]} ${press === undefined ? "isn't there" : "pressed"}`);
          press?.();
        }
        // Who has the keyboard, by the windows themselves: what a page says of its own focus is true after a press sent over DevTools.
        else if (command === "surface-focus") {
          const s = surfaces.get(m[3] ?? ""), yes = (v: boolean): string => (v ? "yes" : "no");
          if (s === undefined || s.win.isDestroyed()) log("surface: the test seam reads a window: none");
          else log(`surface: the test seam reads a window: shown ${yes(s.win.isVisible())}, held back ${yes(frontRule(s).waits)}, can take the keyboard ${yes(s.win.isFocusable())}, has it ${yes(s.win.isFocused())}, a window of this program has it ${yes(BrowserWindow.getFocusedWindow() !== null)}`);
        }
        else continue;
        log(`test: screen seam ${command}`);
      }
    });
  }
  // The preview (compile-time mark): the window reloads when the command says its files changed (a counter in a file, read
  // twice a second, as the acceptance's key file is), and holds the pinned appearance from its first paint.
  if (previewAppearance !== undefined) applyThemeSource(coreThemeSource);
  if (typeof __MOSS_PREVIEW_BUILD__ === "string" && previewReloadFile !== undefined && isAbsolute(previewReloadFile)) {
    let last = "";
    watchFile(previewReloadFile, { interval: 500 }, () => {
      let now = "";
      try { now = readFileSync(previewReloadFile, "utf8").trim(); } catch { return; }
      if (now === last) return;
      const first = last === "";
      last = now;
      if (first || mainWindow === undefined || mainWindow.isDestroyed()) return;
      log("preview: the window's files changed; reloading it");
      mainWindow.webContents.reloadIgnoringCache();
    });
  }
  // The preview's control door, only when its command asked for it (`--control`): a private socket the command relays through.
  if (typeof __MOSS_PREVIEW_BUILD__ === "string" && previewControlSocket !== undefined && previewControlToken !== undefined && isAbsolute(previewControlSocket)) {
    const socketPath = previewControlSocket;
    const token = previewControlToken;
    void import("./preview-control").then((m) => m.startPreviewControl({ socketPath, token, window: () => mainWindow, engine: () => pair?.client, headless, log }));
  }
  startFrontSeam();
  startViewportPressSeam();
  startWindowSeam();
  // CI only (hang-stack.ts, lane CE12): the main thread's JavaScript stack written when its event loop stops. The guard is the
  // compile-time expression itself, so a release build folds it and carries none of hang-stack.ts (TEST_ONLY_APP_STRINGS checks the name).
  if ((typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string") && process.env.MOSS_TEST_HANG_STACK_FILE) {
    startHangStack({ file: process.env.MOSS_TEST_HANG_STACK_FILE, Worker, log });
    // Every event a page's contents, ipcMain and the theme emit, marked before and after (names only), so a stall names the call.
    markEmits(ipcMain as unknown as Emitting, "ipcMain");
    markEmits(nativeTheme as unknown as Emitting, "nativeTheme");
    for (const wc of webContents.getAllWebContents()) markEmits(wc as unknown as Emitting, `wc${wc.id}`);
    app.on("web-contents-created", (_e, wc) => markEmits(wc as unknown as Emitting, `wc${wc.id}`));
    nativeMark = traceMark;
  }
  syncAppearance();
  nativeTheme.on("updated", syncAppearance);
  nativeTheme.on("updated", () => webViews.themeChanged());
  // A card page's scheme is the app's word, told to every card page, shown or not (sealed-scheme.ts): a hidden or offscreen frame does
  // not re-read `prefers-color-scheme` when the Theme changes.
  // A frame the page is removing (a panel just closed) is left out (live-frames.ts, lane CE12): reading it threw out of this listener,
  // which froze a test build's window in Electron's error box and left the other windows' card pages untold in a release.
  nativeTheme.on("updated", () => {
    for (const wc of webContents.getAllWebContents()) {
      nativeMark(`before card pages told the scheme, wc${wc.id}`);
      try {
        tellCardPages(liveFrames(wc, log).map(({ frame, url }) => ({ url, send: (channel, scheme) => frame.send(channel, scheme) })), nativeTheme.shouldUseDarkColors);
      } catch (err) {
        log(`appearance: telling wc${wc.id}'s card pages the scheme threw: ${err instanceof Error ? err.message : String(err)}`);
      }
      nativeMark(`after card pages told the scheme, wc${wc.id}`);
    }
  });
  if (process.platform === "win32") systemPreferences.on("accent-color-changed", syncAppearance);

  for (const e of ["display-metrics-changed", "display-added", "display-removed"] as const) screen.on(e as "display-added", () => {
    // One the person moves goes to where it stands on the displays there are now.
    for (const s of surfaces.values()) if (s.moves && !s.win.isDestroyed() && !windowDrags.isGoing(s.win.id)) { place(s, [s.size.width, s.size.height]); applyVisibility(s); }
    tellSurfaces();
  });
  // lane HS: the browser's pages only where the mount puts them (applyMount starts or stops them as it changes).
  if (mountNow.browser) startBrowser();
  // One release for everything (spec §3.1): this app's record under the home (before any engine runs), then its engine put under
  // the home under the install lock, so the login item and every start use the NEWEST installed copy, not this app's own.
  // lane HS: the host is no app of its own: it records nothing and puts no engine under the home.
  if (program === "code" && (app.isPackaged || typeof __MOSS_TEST_BUILD__ === "string")) writeOwnRecord(home, { program: "code", bundlePath: ownBundle, release: ownRelease }, log);
  const bundledEngine = locateDaemonBinary({ env, packaged, resourcesPath: process.resourcesPath, placement: true });
  // It runs beside the first dial (below): an engine that already answers is connected at once, and the pair's login commands wait for it.
  if (program === "code" && bundledEngine !== undefined && app.isPackaged && typeof __MOSS_TEST_BUILD__ !== "string") {
    // One run of the engine for all of it (`engine prepare`: placement, login item, start); the older steps only if it gave no answer.
    adopted = startClock.time("engine prepare", () => prepareHomeEngine({ binary: bundledEngine, home, profile: identity.profile, bundlePath: ownBundle, signal: prepareStop.signal })).then(async (prep) => {
      // Quitting: the placement finished in the engine's own run; nothing more is asked of the OS for an app that leaves.
      if (prepareStop.signal.aborted) return;
      const placed = prep !== undefined
        ? (prep.placed === undefined ? undefined : { ...prep.placed, reregistered: prep.reregistered, status: prep.status })
        : await adoptHomeEngine(identity.profile, {
          install: () => startClock.time("engine install", () => installEngineCopy({ binary: bundledEngine, home, profile: identity.profile, bundlePath: ownBundle })),
          launcherFor: (binary) => startClock.launcher(cliLauncher({ binary, home, profile: identity.profile })),
          log,
        });
      // Kept for the first OS start only while not yet connected (a dial that connected meanwhile needs neither).
      if (pair === undefined || !engineAnswered(pair.state.kind)) {
        adoptedStatus.put(prep !== undefined ? prep.status : placed?.status);
        adoptedStart.put(prep?.start);
        adoptedNoUnit.put(identity.profile === "dev" && preparedNoLoginUnit(prep));
      }
      if (placed === undefined) log("release: the engine wasn't put under the home; this app starts its own copy");
      else { installedEngine = placed.binary; log(`release: the engine starts from the home's copy (release ${placed.release}${placed.reregistered ? ", the login item re-registered from it" : ""})`); }
    });
  }
  pair = makePair();
  setMenu();
  // The install marker: this home's daemon is the app's (or a package's), so it never updates itself (updater.ts).
  if (packaged) writeInstallMarker(home, installKindOf(process.platform, process.env), log);
  if (devCopy !== undefined) followInstalled();
  // A test-marked build never updates itself: a real release in its place would reach the login keychain.
  // lane HS: start. The host's own menu-bar icon (item 112); it never updates itself (its app does, and stops it first).
  if (program === "host" && !headless && typeof __MOSS_TEST_BUILD__ !== "string") {
    tray = withCodePanel(new AppTray<HostTrayActions>(join(here, "icons"), hostTrayActions(), log, hostTrayMenu, identity.productName));
    trayState = { safeMode, strings: runtime.coreStrings(), soundMuted: prefs.soundMuted };
    syncFourFingerTap();
    refreshTray();
  }
  // lane HS: end
  if (program === "code" && !headless && !preview && typeof __MOSS_TEST_BUILD__ !== "string") {
    // The app's own updates (updater.ts): packaged builds only, never a headless or test run (no network from those).
    const say = (what: "ready" | "failed" | "place" | "room", version: string, missing?: string) => {
      const t = (key: string) => translate(runtime.coreStrings(), `moss.core.update.${what}.${key}`, { version, ...(missing === undefined ? {} : { missing }) });
      new Notification({ title: t("title"), body: t(missing === undefined ? "body" : "bodyBy") }).show();
    };
    updaterStarts = startUpdater({
      packaged: app.isPackaged, home, fixedPlace: runsFromImage(ownBundle),
      resourcesPath: process.resourcesPath,
      log,
      onReady: (version) => {
        // Once for a version: each check says a downloaded one again, and it may wait for days.
        const told = installs.ready === version ? undefined : updateNotice(attempts.cameToNothing(version), wentBack?.holds(version) === true);
        if (told !== undefined) say(told, version);
        updateNews.downloaded(version);
        void installs.downloaded(version);
      },
      onFound: (version) => installs.newer(version),
      onNone: () => installs.gone(),
      onCannot: (version, why, missing) => say(why, version, missing),
    }).then((u) => { updater = u; }).catch((err: unknown) => log(`updater: ${why(err)}`));
    takeCodeTray();
  }
  // A test-marked build's feed seam (packages/app-release/src/test-feed.ts; compiled out of a real build, the module with it):
  // with both of the try's variables set, the real updater reads the try's own feed on 127.0.0.1 under the try's own key, headless
  // too, with no notification and no tray; the update installs at the daemon's first idle moment as the app quits, and the app is
  // never reopened by the updater (updater.ts): the try starts the new app by its path.
  // The acceptance's row runs it from source and installs nothing: where the install would be, the app ends.
  if (program === "code" && (typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string")) {
    const feed = testFeedFromEnv(process.env, log);
    const config = join(home, "run", "test-update.yml");
    const installsNothing = process.env.MOSS_TEST_UPDATE_INSTALLS_NOTHING === "1" ? { config, ends: () => { log(`updater: ${FEED_SEAM_MARKER}: nothing is installed; the app ends here`); ways.exit(0); } } : undefined;
    if (installsNothing !== undefined) writeFileSync(config, "provider: generic\nurl: http://127.0.0.1/\nupdaterCacheDirName: moss-acceptance-update\n");
    const testFeed = feed === undefined || (installsNothing === undefined && !app.isPackaged) ? undefined : { ...feed, ...(installsNothing !== undefined ? { installsNothing } : {}) };
    if (testFeed !== undefined) {
      void startUpdater({
        packaged: app.isPackaged, home, resourcesPath: process.resourcesPath, log, testFeed,
        onReady: (version) => {
          log(`updater: ${FEED_SEAM_MARKER}: ${version} downloaded and checked`);
          void installs.downloaded(version);
        },
        onFound: (version) => installs.newer(version),
        onNone: () => installs.gone(),
      }).then((u) => { updater = u; }).catch((err: unknown) => log(`updater: ${why(err)}`));
    }
  }
  // A start by the user opens the window; a start by the daemon or at login doesn't. A headless run opens it hidden.
  mayOpen = true;
  if (openedWaiting.length > 0) void placeOpened().catch((err: unknown) => log(`opened: ${why(err)}`));
  if (start.by === "user" && args.ask !== undefined && !headless) openAsked(args.ask);
  else if (start.by === "user" || headless) void openMainWindow();
  if (process.platform === "darwin") tellIconMenu();
  startClock.at("first dial");
  await pair.start();
  if (args.smoke) await smoke();
}

// ------------------------------------------------------------------------------------------------
// The pair
// ------------------------------------------------------------------------------------------------

// The sealed frames' store (spec §5.5; E-M3): cards in through the app's role events, frame channels and answers out,
// signed by the answer key. The store holds them; the sealed scheme serves the frames; nothing logs the fields.
const sealed = new SealedFrames();
// The timing lines: when a surface first asks for a card's frames (the fallback's own page aside).
sealed.onMinted = (cardId, element, windowId) => {
  if (element !== "own") noteStep(cardId, windowId, "frames asked");
  // lane HS (R12): the surface that asked for a pending card's frames is its drawer, shown again if it stood down.
  const drawer = windowId === undefined ? undefined : [...surfaces.values()].find((x) => !x.win.isDestroyed() && x.win.id === windowId);
  if (drawer !== undefined && stoodDown.has(drawer.ref)) applyVisibility(drawer);
};
/** The bots' names by id, as the daemon lists them (`bot.list`), so a card says "Alpha wants to…" and not an id. Refilled
 *  on each connection and when a card's bot isn't known yet; a name never decides anything, it only fills a sentence. */
const botNames = new Map<string, string>();
/** Coding sessions may have no title yet when their first command needs approval. */
const sessionNames = new Map<string, string>();
/** The sessions that wait for the person: the first rows of the bell's list in MOSS Code's windows, which read it again as they change. */
/** Who waits, once for all of this app: the bell's rows, and the small window's mark (`waits`, told when a session's answer to that turns). */
const waiting = new WaitingSessions((id) => floatNow?.sessionChanged(id));
/** What was lost with a page that stopped, for the bell's list. */
const lostWork = new LostWork();
function tellBell(): void {
  if (program !== "code") return;
  for (const w of appWindows()) runtime.rootMessage(w.id, { type: "core-notices" });
  tellNotices();
}
/** The private chats of this app's window: deleted as it closes or quits, asked about before an update or a restart (`private-chats.ts`). */
const privateChats = new PrivateChatsHere({ log, changed: () => unsavedReport.changed() });
/** MOSS's own parts that draw an open private chat. No other hears of one: the sidebar would list it. */
const PRIVATE_CHAT_PARTS = ["moss/shell", "moss/conversation", "moss/composer"] as const;
/** The menu on MOSS Code's icon: the Mac's Dock menu (the icon is there while a window is), Windows' tasks. Its lines only open a session or
 *  the page a new one is begun on. The host has no icon. */
const iconSessions = new IconSessions();
const iconMenu = new IconMenu({
  platform: process.platform, get createWords() { return translate(runtime.coreStrings(), "moss.kit.codeMenu.new"); }, flags: CODE_ICON_FLAGS, ...(app.isPackaged ? { program: process.execPath } : {}),
  setDock: (items) => app.dock?.setMenu(Menu.buildFromTemplate(items)),
  setTasks: (tasks) => { app.setUserTasks(tasks); },
  go: (ask) => openAsked(ask),
  log: (line) => log(line),
});
function tellIconMenu(): void {
  if (program === "code" && !quiet) iconMenu.show(iconSessions.rows(waiting.rows(), key => translate(runtime.coreStrings(), key)));
}
function openAsked(ask: IconAsk): void {
  void openFromAnywhere("create" in ask ? { newSession: true } : { session: ask.open }).catch((err: unknown) => log(`icon menu: it didn't open: ${why(err)}`));
}
function rememberSession(row: { id?: string; title?: string; backend?: string }): void {
  const name = row.title?.trim() || row.backend;
  if (row.id && name) sessionNames.set(row.id, name.slice(0, 100));
}
/** Main's own question before Fully automatic: a native dialog over the window that no page can draw or answer. A headless run has no one to ask: no. */
async function askFullyAutomatic(windowId: number, q: { environment: string; self: boolean; choice: string; session?: boolean; codingStart?: string }): Promise<boolean> {
  // A headless test-marked or acceptance build answers as the harness wrote (MOSS_TEST_QUESTION_FILE: `yes`, else Cancel) and logs what was asked;
  // a release compiles that out and always asks the person.
  if ((typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string") && headless && process.env.MOSS_TEST_QUESTION_FILE) {
    log(`test: main asked ${q.session === true ? "Set this session to" : `Set ${q.environment} to`} ${q.choice}?`);
    try { return readFileSync(process.env.MOSS_TEST_QUESTION_FILE, "utf8").trim() === "yes"; } catch { return false; }
  }
  if (headless || preview) return false;
  const parent = BrowserWindow.fromId(windowId);
  const options = { type: "question" as const, ...automaticQuestion(runtime.coreStrings(), q), defaultId: 0, cancelId: 0, noLink: true };
  const r = parent !== null && !parent.isDestroyed() ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
  return r.response === 1;
}
/** The key that allows a card, as this process saw it, and what the person wrote to go with their answers (card-extras.ts). */
const cardKeys = new CardKeys();
const cardNotes = new CardNotes();
/** What each window's shell last said of its place (`app.open` waits on it). */
const shellStates = new Map<number, ShellState>();
/** What each window's shell could close now (its panel's tabs and its session strip's), for the close chord. */
const shellTabCounts = new Map<number, { panel: number; sessions: number }>();
/** The windows something dims now (Settings, the search, a question over the window). */
const dimmedWindows = new Set<number>();
/** The app's bell stands over the window's frame, but not while a card waits (its buttons would count as covered) nor while something dims the window (what
 *  dims it can't reach over the frame): the shell draws the bell then. */
function placeBell(windowId: number): void {
  runtime.rootMessage(windowId, { type: "core-notices-placement", floating: !sealed.anyPending() && !dimmedWindows.has(windowId) });
}

/** A tab chord to the window's shell, which acts on the row the focus is in (`where: "panel"`: a browser page's own, whose focus is not in the document). */
function tabKey(win: BrowserWindow, chord: TabChord, where?: "panel"): void {
  runtime.command(win.id, "tab-key", { chord, ...(where !== undefined ? { where } : {}) });
}
async function refreshBotNames(client: { request<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T> }): Promise<void> {
  try {
    const r = await client.request<{ bots?: { id?: unknown; name?: unknown }[] }>("bot.list", {}, 4_000);
    for (const b of r.bots ?? []) if (typeof b.id === "string" && typeof b.name === "string" && b.name !== "") botNames.set(b.id, b.name.slice(0, 60));
  } catch { /* the id stands in */ }
}
let signedDevice: string | undefined;
// The app's own fallback card (§5.5): whose 2-second timers run, which window stands before the user, and the card's
// own page answers on its own channel.
/** The last visibility verdict of each sealed frame (by its token), so a change is logged once. */
const sealedSeen = new Map<string, boolean>();
/** The sealed frames whose page has said "visible" at least once (watchSealedDraw redraws only a page that never has). */
const sealedEverSeen = new Set<string>();
/** The ones whose page has read a part of its button inside its frame (sealed-redraw.ts asks those before it hides a frame). */
const sealedHasRoom = new Set<string>();
/** How many "reads in" lines (the page's visibility terms) each sealed button frame has logged. */
const sealedTermsLogged = new Map<string, number>();
/** 2 s; times the acceptance run's scale on a test or source build (`test-scale.ts`), never on a released app. */
const FALLBACK_DELAY_MS = 2_000 * testTimeScale(process.env, app.isPackaged && typeof __MOSS_TEST_BUILD__ !== "string" && typeof __MOSS_ACCEPTANCE_BUILD__ !== "string");
/** Each pending card's own-card timer or window (fallback-net.ts); the window is made by `showFallbackCard`. */
const fallbacks = new FallbackNet<Electron.BrowserWindow>({ delayMs: FALLBACK_DELAY_MS, show: (id, strip) => showFallbackCard(id, strip), closeWindow: (w) => w.close(), isAlive: (w) => !w.isDestroyed(), changed: () => restack() });
/** The fallback card's window: a card's own width, a height that fits what it says up to a sane most (it scrolls inside
 *  beyond that, its buttons staying in view). */
const FALLBACK_WIDTH = 440;
const FALLBACK_MIN_HEIGHT = 190;
/** The small card about an app is never taller than what it says. */
const FALLBACK_SMALL_HEIGHT = 96;
const fallbackFloor = (cardId: string): number => (sealed.isSmall(cardId) ? FALLBACK_SMALL_HEIGHT : FALLBACK_MIN_HEIGHT);
const FALLBACK_MAX_HEIGHT = 560;

/** A card's own 2-second timer: once it runs, the app's own card page stands before the user (shown, never brought in
 *  front). A part's own button disarms its card's: its own `sealedAnswer` burns the store's channel and calls here. */
/** When each card arrived, and what each surface did with it since: one timing line per surface and step (ids and times
 *  only), so a fallback that fired says which surface was late and at which step: its frames asked for, a button of
 *  its showing, both buttons showing. */
const cardArrived = new Map<string, { at: number; seen: Set<string> }>();
/** The engine's offer to copy an old install's home (a `change` card, `home-copy`), by id, while it waits: the setup
 *  guide waits for it (it comes first). */
const homeCopyCards = new Set<string>();
function noteStep(cardId: string, windowId: number | undefined, step: "frames asked" | "a button visible"): void {
  const arrived = cardArrived.get(cardId);
  if (arrived === undefined) return;
  const where = surfaceName(windowId);
  const key = `${step}\u0000${where}`;
  if (arrived.seen.has(key)) return;
  arrived.seen.add(key);
  log(`card: ${cardId} ${step} in ${where} ${Date.now() - arrived.at} ms after it arrived`);
}
function surfaceName(windowId: number | undefined): string {
  if (windowId === undefined) return "a frame with no window";
  if (mainWindow !== undefined && !mainWindow.isDestroyed() && mainWindow.id === windowId) return "the main window";
  const sessionWindowName = windowNameOf(windowId);
  if (sessionWindowName !== undefined) return `the session window ${sessionWindowName}`;
  for (const s of surfaces.values()) if (!s.win.isDestroyed() && s.win.id === windowId) return s.ref;
  // The app's own card pages: the window's strip (lane RT), or the safety net's fallback card.
  for (const f of fallbacks.values()) if (f.win !== undefined && !f.win.isDestroyed() && f.win.id === windowId) return f.strip === true ? `the window's strip (window ${windowId})` : `the fallback card (window ${windowId})`;
  return `window ${windowId}`;
}
/** Each surface's asks for a card's frames until one is made (the timing lines' "frames asked" is the first one made):
 *  the first ask's time and what came of it, and how many came back "not yet" (the app hadn't heard of the card) or
 *  refused before the first that was made. */
const cardAsks = new Map<string, Map<string, { first: number; outcome: string; notYet: number; refused: number; made: boolean }>>();
function noteAsk(cardId: string, windowId: number | undefined, outcome: SealedAskOutcome): void {
  if (outcome === "made" && windowNameOf(windowId) !== undefined) drawnInWindow(cardId);
  const arrived = cardArrived.get(cardId);
  const where = surfaceName(windowId);
  let bySurface = cardAsks.get(cardId);
  if (bySurface === undefined) {
    bySurface = new Map();
    cardAsks.set(cardId, bySurface);
    if (cardAsks.size > 64) cardAsks.delete(cardAsks.keys().next().value!);
  }
  let a = bySurface.get(where);
  if (a === undefined) {
    a = { first: Date.now(), outcome, notYet: 0, refused: 0, made: false };
    bySurface.set(where, a);
    log(`card: ${cardId} first ask in ${where} ${arrived === undefined ? "before it arrived" : `${Date.now() - arrived.at} ms after it arrived`} (${outcome})`);
  }
  if (a.made) return;
  if (outcome === "not yet") a.notYet++;
  if (outcome === "refused") a.refused++;
  if (outcome === "made") {
    a.made = true;
    if (a.notYet > 0 || a.refused > 0) log(`card: ${cardId} asks in ${where} before the first made: ${a.notYet} not yet, ${a.refused} refused`);
  }
}
/** When `card_pending` reached each plugin's own connection, against the card's arrival on the app's. */
const cardTold = new Map<string, Set<string>>();
function noteTold(cardId: string, pluginId: string): void {
  let told = cardTold.get(cardId);
  if (told === undefined) {
    told = new Set();
    cardTold.set(cardId, told);
    if (cardTold.size > 64) cardTold.delete(cardTold.keys().next().value!);
  }
  if (told.has(pluginId)) return;
  told.add(pluginId);
  const arrived = cardArrived.get(cardId);
  log(`card: ${cardId} pending told to ${pluginId}'s layer ${arrived === undefined ? "before it arrived" : `${Date.now() - arrived.at} ms after it arrived`}`);
}
/** The row 42 diagnosis (a headless test-marked or acceptance build only): CPU by process every 2 s, and which process
 *  draws which window's frames. Origins only: a frame's path and query (its tokens) never go in the log. */
function startProcessDiag(): void {
  let lastCpu = new Map<number, number>();
  let lastAt = Date.now();
  let lastMap = "";
  let lastStates = "";
  const origin = (url: string): string => {
    try {
      const u = new URL(url);
      return `${u.protocol}//${u.host}`;
    } catch {
      return "?";
    }
  };
  const read = () => {
    const now = Date.now();
    const secs = Math.max(0.001, (now - lastAt) / 1000);
    const cpu = new Map<number, number>();
    const parts: string[] = [];
    for (const m of app.getAppMetrics()) {
      const total = m.cpu.cumulativeCPUUsage;
      if (total === undefined) continue;
      cpu.set(m.pid, total);
      const before = lastCpu.get(m.pid);
      if (before !== undefined) parts.push(`${m.type}:${m.pid} ${(((total - before) / secs) * 100).toFixed(1)}%`);
    }
    lastCpu = cpu;
    lastAt = now;
    if (parts.length > 0) log(`diag: cpu over ${secs.toFixed(1)} s ${parts.join(" ")}`);
    const map: string[] = [];
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) continue;
      const byPid = new Map<number, Set<string>>();
      for (const { frame: f, url } of liveFrames(win.webContents, log)) {
        const set = byPid.get(f.osProcessId) ?? new Set<string>();
        set.add(origin(url));
        byPid.set(f.osProcessId, set);
      }
      const [w, h] = win.getContentSize();
      map.push(`${surfaceName(win.id)} (${w}x${h}, visible ${win.isVisible()}, throttled ${win.webContents.getBackgroundThrottling()}): ${[...byPid].map(([pid, o]) => `${pid} ${[...o].join(",")}`).join(" | ")}`);
    }
    const states = runtime.frameStates();
    if (states !== lastStates) {
      lastStates = states;
      log(`diag: frame mounts: ${states}`);
    }
    const line = map.join(" ;; ");
    if (line !== lastMap) {
      lastMap = line;
      log(`diag: frames by process: ${line}`);
    }
  };
  read();
  const t = setInterval(read, 2_000);
  t.unref?.();
}
function noteBothVisible(cardId: string, windowId: number | undefined): void {
  const arrived = cardArrived.get(cardId);
  if (arrived === undefined || !sealed.buttonsVisible(cardId, windowId)) return;
  const where = surfaceName(windowId);
  if (arrived.seen.has(where)) return;
  arrived.seen.add(where);
  log(`card: ${cardId} both buttons visible in ${where} ${Date.now() - arrived.at} ms after it arrived`);
}

/** Where each pending card is drawn now (card-place.ts), and which cards a part of the main window has asked frames for (its
 *  conversation draws them in place). A card that arrives while the window is in front waits a beat for the conversation's ask
 *  before it is the window's own card; a move (the window comes forward or goes back) is decided at once, on what is known. */
const cardPlaces = new Map<string, CardPlace>();
const windowDraws = new Set<string>();
/** Where the engine's router placed each pending card (lane RT: `card_placed` wins; a `card.placement` answer only fills in
 *  a card no event placed; card-place.ts `PlacementBook`). */
const enginePlaces = new PlacementBook();
/** lane HS: whether the router has placed a pending card in a window (the host's island then steps aside, as a window's
 *  island does for its own window in front: the host has no window of its own to watch). */
/** lane HS: the engine's word (`host.front`) that a MOSS or MOSS Code window is in front: the host's island then draws no
 *  strip line, as a window's own island doesn't. A card placed on the island still wins (`surfaceEnvironment`). */
let engineFront = false;
const windowHoldsCard = (): boolean => [...enginePlaces.entries()].some(([id, p]) => (p.kind === "strip" || p.kind === "conversation") && sealed.isPending(id));
/** Whether the router has placed any pending card on the island (it then never steps aside, §3.5). */
const islandHoldsCard = (): boolean => [...enginePlaces.entries()].some(([id, p]) => (p.kind === "island" || p.kind === "elsewhere") && sealed.isPending(id) && !isOwnChange(id));
/** The engine's word on a card's place (a `card_placed` event, or a snapshot's entry the book took): kept, and the card placed
 *  again; the surfaces hear it (the island takes or lets go). */
function enginePlaced(cardId: string, place: CardPlacement, from: "event" | "snapshot" = "event"): void {
  const was = islandHoldsCard();
  const onIsland = (p: CardPlacement | undefined) => p !== undefined && (p.kind === "island" || p.kind === "elsewhere");
  const cardMoved = onIsland(enginePlaces.get(cardId)) !== onIsland(place);
  const wasWindow = windowHoldsCard();
  if (from === "event") enginePlaces.placed(cardId, place);
  else if (enginePlaces.snapshot([{ card: cardId, place }]).length === 0) return;
  // lane HS (B1): each placement decides again whether this program keeps a fallback for the card: one stood down for its
  // placement is armed again when the card comes to this program (a card whose own buttons showed stays disarmed).
  if (!fallbackHere(cardId)) { if (fallbacks.has(cardId)) { disarmFallback(cardId); heldOffFallbacks.add(cardId); } }
  else if (heldOffFallbacks.delete(cardId) && sealed.isPending(cardId)) void armFallback(cardId);
  if (cardPlaces.has(cardId)) placeCardNow(cardId);
  if (isOwnChange(cardId)) tellNotices();
  if (isOwnChange(cardId)) {
    // One notification for each card: this program's goes when another one tells it.
    if (!tellsHere(cardId)) { ownChangeNotifier.forget(cardId); ownChangeNotices.withdraw(cardId); }
    else if (place.kind === "elsewhere") notifyOwnChange(cardId);
  }
  // A card's place changed: the buttons that showed it in the old place don't count in the new one.
  if (from === "event" && sealed.isPending(cardId) && !fallbacks.isLive(cardId) && !buttonsInPlace(cardId) && fallbackHere(cardId)) void armFallback(cardId);
  tellGuideAside();
  // The surfaces hear it only when the island's hold changes (their `mainFront`): a message on every placement made the
  // island measure itself again under the pointer.
  if (was !== islandHoldsCard()) {
    for (const s of surfaces.values()) applyVisibility(s);
    tellSurfaces();
  } else if (program === "host" && (cardMoved || wasWindow !== windowHoldsCard())) tellSurfaces(); // lane HS: the host's island draws only placed cards: each one it takes or lets go
}
/** Whether a window is one of the island's surfaces (the ones that may draw a card's frames for a card placed on the island). */
const isIslandWindow = (windowId: number | undefined): boolean => windowId !== undefined && [...surfaces.values()].some((s) => !s.win.isDestroyed() && s.win.id === windowId && s.cards);
/** Whether the buttons of a card show in the place the router put it: a button in a place a press is refused from (the main
 *  window's conversation for a card on the island, an island surface for a card in the window) shows it to nobody who can
 *  answer, so it never holds the fallback back (a card on the island whose island folded to its strip sat with no Approve to
 *  press while the window's own frames, which the router had not chosen, counted). */
function buttonsInPlace(cardId: string): boolean {
  const placed = enginePlaces.get(cardId);
  return sealed.buttonsVisible(cardId, (w) => windowShowsCard(placed, isIslandWindow(w)));
}
/** The place a pending card was shown on went away (card-replace.ts): placed again by the same rule as its first place, the net
 *  armed if none runs and no place shows the buttons. */
const replacer = new CardReplacer({
  cardsIn: (windowId, closed, documentKey) => sealed.windowGone(windowId, closed, documentKey),
  isPending: (id) => sealed.isPending(id),
  arrived: (id) => cardArrived.has(id),
  placedOnce: (id) => cardPlaces.has(id),
  // The place is decided again by the same rule; one that did not change leaves an open card of the app's own as it is.
  place: (id) => placeCardNow(id),
  restack: () => restack(),
  engineplace: (id) => enginePlaces.get(id),
  front: () => mainWindowFront(mainState()),
  drawnInWindow: (id) => windowDraws.has(id),
  buttonsShown: (id) => buttonsInPlace(id),
  fallbackHere: (id) => fallbackHere(id),
  fallbackRunning: (id) => fallbacks.isLive(id),
  fallbackWindowOpen: (id) => fallbacks.isOpen(id),
  armFallback: (id) => { fallbacks.armIfNone(id); },
  showFallbackNow: (id) => fallbacks.showNow(id),
  log,
});
const CONVERSATION_ASK_GRACE_MS = 400;
function drawnInWindow(cardId: string): void {
  if (windowDraws.has(cardId)) return;
  windowDraws.add(cardId);
  // The conversation came to draw a card the app's own card was showing: one place at a time.
  if (cardPlaces.get(cardId) === "window") placeCardNow(cardId);
}
/** Whether a card is about what the person started themselves (`isOwnChangeCard`). */
function isOwnChange(cardId: string): boolean {
  return isOwnChangeCard(sealed.get(cardId));
}
/** What the person started themselves (a plugin added in a terminal, a device from another computer) never raises, restores, shows,
 *  focuses or opens a window by itself: when no window of ours is in front, one silent system notification is shown
 *  instead, whose click brings MOSS Code's window forward (the card keeps waiting for the window's strip). */
const ownChangeNotices = new CardNotices<Notification>();
const ownChangeNotifier = new OwnChangeNotifier({
  headless,
  notificationsSupported: () => Notification.isSupported(),
  needsYouOn: () => needsYouSwitch(async () => {
    const c = pair?.client;
    if (c === undefined) return undefined;
    const id = await notifierOf(c);
    if (!id) return undefined;
    return await c.request<{ settings?: { key: string; scope?: string; someBot?: true; value?: unknown }[] }>("plugin.settings.get", { id }, 3_000);
  }),
  isFront: () => (program === "host" ? engineFront || windowHoldsCard() : mainWindowFront(mainState())),
  tells: (id) => tellsHere(id),
  bringForward: (_id, app) => {
    if (program === "host") {
      const action = app === "MOSS Code" ? "open-code" : "open-moss";
      void pair?.client?.request("host.menu", { action }, 10_000).catch((err: unknown) => log(`host: ${action} failed: ${why(err)}`));
      return;
    }
    bringWindowForward(() => mainWindow, showMainWindow, openMainWindow);
  },
  showNotification: (payload, onClick, card) => {
    if (!sealed.isPending(card)) return;
    const n = new Notification({ ...(process.platform === "darwin" ? { id: systemId(cardNotice(card)) } : {}), ...payload });
    ownChangeNotices.show(card, n);
    n.on("click", onClick);
    n.show();
  },
  log,
  appName: program === "host" ? "MOSS" : "MOSS Code", strings: () => runtime.coreStrings(),
});
/** What the person started and hasn't answered, in the bell's list while it is placed in this app's window: its question, a press away. */
const OWN_CARD_ROW = "card:"; // (the shell's bell reads it: `waitingPlace`)
function ownCardRows(): WaitingRow[] {
  const listed = waiting.rows();
  return sealed.pendingIds().flatMap((id) => {
    const card = sealed.get(id);
    // (A session that waits has a row of its own.)
    if (card === undefined || !isOwnChangeCard(card) || !ownChangeMayDraw(enginePlaces.get(id)) || listed.some((r) => r.open === card.session)) return [];
    const title = card.fields.title as { type?: unknown; text?: unknown } | undefined;
    return [{ id: OWN_CARD_ROW + id, open: OWN_CARD_ROW + id, title: card.say?.title ?? (title?.type === "text" && typeof title.text === "string" ? title.text : ""), since: card.issuedAt }];
  });
}
/** A press on its row: the card is where it is drawn already (Settings, its conversation), or comes up in the window. */
function openOwnCard(cardId: string): void {
  if (!sealed.isPending(cardId) || !fallbackHere(cardId) || windowDraws.has(cardId)) return;
  fallbacks.showNow(cardId, true);
}
/** Which of the two apps are on this environment, as the engine says now. */
const appsHere = async (): Promise<("moss" | "code")[] | undefined> =>
  (await pair?.client?.request<{ apps?: ("moss" | "code")[] }>("host.status", {}, 3_000).catch(() => undefined))?.apps;
const tellsHere = (cardId: string): boolean => tellsOwnChange(program, enginePlaces.get(cardId), hostOwnsScreen(hostStateNow));
function notifyOwnChange(cardId: string): void {
  const card = sealed.get(cardId);
  if (!isOwnChangeCard(card) || !sealed.isPending(cardId)) return;
  const notice = pairJoinNotice(card!.fields, (name) => joinWords(runtime.coreStrings(), name));
  // One in a bot's conversation has the bot's own notification.
  if (notice === undefined && notifierTells(card!)) return;
  const botName = card!.bot !== undefined ? botNames.get(card!.bot) : undefined;
  void (async () => {
    // The host opens one of the apps: a coding session's card is MOSS Code's, any other MOSS's, and each the other's where that one isn't installed.
    const app = program !== "host" ? undefined : appThere(card!.session !== undefined && card!.bot === undefined ? "code" : "moss", await appsHere()) === "code" ? "MOSS Code" : "MOSS";
    await ownChangeNotifier.notify({ id: cardId, ...(notice !== undefined ? { notice } : {}), ...(botName !== undefined ? { botName } : {}), ...(app !== undefined ? { app } : {}) });
  })();
}
function placeCardNow(cardId: string): void {
  if (!sealed.isPending(cardId)) { cardPlaces.delete(cardId); return; }
  const now = placeFromEngine(enginePlaces.get(cardId), { front: mainWindowFront(mainState()), drawnInWindow: windowDraws.has(cardId) });
  const before = cardPlaces.get(cardId);
  if (before === now) return;
  cardPlaces.set(cardId, now);
  if (cardPlaces.size > 256) cardPlaces.delete(cardPlaces.keys().next().value!);
  log(placeLine(cardId, now, before));
  dimUnderCards();
  if (isOwnChange(cardId)) {
    if (program === "code" && ownChangeMayDraw(enginePlaces.get(cardId))) notifyOwnChange(cardId);
    tellBell();
    if (!ownChangeMayDock(program, sealed.get(cardId), enginePlaces.get(cardId))) { disarmFallback(cardId); return; }
  }
  const own = fallbacks.get(cardId);
  const act = netMove(before, now, fallbacks.isOpen(cardId));
  if (act === "show-strip") {
    // The window's own card, at once while the window is in front (never spawning a visible card window while hidden,
    // minimized, behind or closed; `movePendingCards` draws it as soon as the person brings the window forward).
    if (headless || mainWindowFront(mainState())) {
      if (own !== undefined) clearTimeout(own.timer);
      fallbacks.set(cardId, { timer: setTimeout(() => undefined, 0), fired: true, strip: true });
      void showFallbackCard(cardId, true);
    }
  } else if (act === "stand-down") {
    // The conversation draws it, or the island does: the app's own card stands down, its timer starts over as the safety net.
    disarmFallback(cardId);
    void armFallback(cardId);
  }
}
/** A card arrives: the island's at once; one for the window gets a beat for its conversation to ask for it. */
function placeArrivedCard(cardId: string): void {
  const placed = enginePlaces.get(cardId);
  if (placed !== undefined ? placed.kind !== "strip" && placed.kind !== "conversation" : !mainWindowFront(mainState())) { placeCardNow(cardId); return; }
  const t = setTimeout(() => placeCardNow(cardId), CONVERSATION_ASK_GRACE_MS);
  t.unref?.();
}
/** The window's front state changed: every card still waiting is placed again (a card in the middle of its own grace waits for it). */
function movePendingCards(): void {
  const front = mainWindowFront(mainState());
  for (const id of sealed.pendingIds()) {
    if (cardPlaces.has(id)) placeCardNow(id);
    if (front && cardPlaces.get(id) === "window" && !fallbacks.isOpen(id) && fallbackHere(id)) fallbacks.showNow(id, true);
  }
}

/** A card the core told the app of (`card_requested`), or one already waiting when the app connected (`card.list`): the
 *  store's copy, its fallback timer and its place, once. Its id and kind only in the log (no text): the acceptance run
 *  checks the app was told of each card it answers. */
function cardArrivedNow(card: { id: string; kind: string; change?: string }, waiting = false): void {
  if (card.change === "home-copy") { homeCopyCards.add(card.id); queueMicrotask(tellGuideAside); }
  if (cardArrived.has(card.id)) return;
  sealed.fromCore(card);
  if (!sealed.isPending(card.id)) return;
  runtime.appIcons.want(card as { accessRow?: unknown; computer?: unknown });
  sealed.unlocks.want(card as { id?: unknown; accessRow?: unknown });
  restack(); // lane HS (R12): every third-party on-screen part hides at once, before any of the card's buttons can show
  cardArrived.set(card.id, { at: Date.now(), seen: new Set() });
  armFallback(card.id);
  if (isOwnChange(card.id)) tellNotices();
  placeArrivedCard(card.id);
  if (enginePlaces.get(card.id)?.kind === "elsewhere" && tellsHere(card.id)) notifyOwnChange(card.id);
  log(`card: a ${card.kind} card ${card.id} arrived${waiting ? " (waiting when the app connected)" : ""}`);
}
function cardWaitingAtConnect(c: unknown): void {
  const card = c as { id?: unknown; kind?: unknown } | null;
  if (card === null || typeof card !== "object" || typeof card.id !== "string" || typeof card.kind !== "string") return;
  cardArrivedNow(card as { id: string; kind: string }, true);
}

async function armFallback(cardId: string, keepRunning = false): Promise<void> {
  // lane HS (B1): one card in one place: only the program the router's placement names arms its own card (and one held
  // off is armed when a later placement brings it here).
  if (!fallbackHere(cardId)) { fallbacks.disarm(cardId); heldOffFallbacks.add(cardId); return; }
  if (keepRunning) fallbacks.armIfNone(cardId); else fallbacks.arm(cardId);
}

function disarmFallback(cardId: string): void {
  fallbacks.disarm(cardId);
}

// lane HS: start. R12's host half (host-stacking.ts).
/** The surfaces standing down for a pending card, by ref (said once each way). */
const stoodDown = new Set<string>();
/** The windows that are dimmed under the person's own card. */
const cardDims = new Set<number>();
function dimUnderCards(): void {
  if (program !== "code") return;
  // The person's own that Settings draws inside the window counts as another's: it must not be covered either.
  const others = sealed.pendingIds().filter((id) => !(isOwnChange(id) && cardPlaces.get(id) === "window")).map((id) => cardPlaces.get(id));
  for (const w of appWindows()) {
    const on = dimsUnderOwnCard([...fallbacks.values()].some((f) => f.over === w.id && f.win !== undefined && !f.win.isDestroyed()), others);
    if (on === cardDims.has(w.id)) continue;
    if (on) cardDims.add(w.id); else cardDims.delete(w.id);
    runtime.rootMessage(w.id, { type: "core-dim", on });
  }
}
/** Every surface follows the stacking rule again (a card came, was answered, or its own card showed or went). */
let noticesFloating: boolean | undefined;
function restack(): void {
  if (program === "code") {
    const floating = !sealed.anyPending();
    if (floating !== noticesFloating) {
      noticesFloating = floating;
      for (const w of appWindows()) placeBell(w.id);
      tellNotices();
    }
    dimUnderCards();
  }
  for (const s of surfaces.values()) applyVisibility(s);
  tellGuideAside();
  // lane HS (the reviewer's S): decided again at the earliest expiry, when a card stops being pending with no event.
  clearTimeout(expiryRestack);
  const next = sealed.nextExpiry();
  if (next !== undefined) { expiryRestack = setTimeout(restack, Math.min(Math.max(0, next - Date.now()) + 50, 2 ** 31 - 1)); expiryRestack.unref?.(); }
}
let expiryRestack: ReturnType<typeof setTimeout> | undefined;
/** Holds the setup guide's read-again message back until the engine's sign-in events pause. */
let guideKeysTimer: ReturnType<typeof setTimeout> | undefined;
/** The setup guide steps aside while a card waits in this window (or the old home's copy does), and is back after. */
let guideAsideNow = false;
function tellGuideAside(): void {
  if (program !== "code") return;
  const aside = guideStepsAside({
    places: enginePlaces.entries(), pending: (id) => sealed.isPending(id), program,
    copyWaits: [...homeCopyCards].some((id) => cardArrived.has(id)),
  });
  if (aside === guideAsideNow) return;
  guideAsideNow = aside;
  if (mainWindow !== undefined && !mainWindow.isDestroyed()) runtime.rootMessage(mainWindow.id, { type: "core-page-aside", aside });
}
let surfacesTimer: ReturnType<typeof setTimeout> | undefined;
let lastSurfaces = "";
function scheduleSurfacesReport(): void {
  if (program !== "host" || surfacesTimer !== undefined) return;
  surfacesTimer = setTimeout(() => {
    surfacesTimer = undefined;
    // (One that is out of every picture is none of what an agent sees: it neither blanks nor avoids it.)
    const wins = [...[...surfaces.values()].filter((s) => !(s.moves && !s.inPictures && process.platform !== "linux")).map((s) => ({ id: s.ref, win: s.win })), ...[...fallbacks].filter(([, f]) => f.win !== undefined).map(([id, f]) => ({ id: `card:${id}`, win: f.win! }))]
      .filter((w) => !w.win.isDestroyed()).map((w) => ({ id: w.id, visible: w.win.isVisible(), bounds: w.win.getBounds() }));
    const windows = surfacesReport(wins);
    // Named beside them, so that the engine's log has every window that stands there.
    const apart = [...surfaces.values()].filter((s) => s.moves && !s.inPictures && process.platform !== "linux" && !s.win.isDestroyed() && s.win.isVisible()).map((s) => s.ref.slice(0, 128)).slice(0, 64);
    const said = JSON.stringify([windows, apart]);
    if (said === lastSurfaces || pair?.client === undefined) return;
    lastSurfaces = said;
    pair.client.request("host.surfaces", { windows, ...(apart.length > 0 ? { outOfPictures: apart } : {}) }, 5_000).catch(() => { lastSurfaces = ""; });
  }, 200);
  surfacesTimer.unref?.();
}
// lane HS: end

/** The app's own card page: the whole card, its fields and buttons, from the app's own scheme (its own single-use
 *  channel), shown without taking the focus (the user's own app in front stays). */
/** The windows in which MOSS's own shell has something open over them, by their presence names. */
const shellDimmedWindows = (): (string | undefined)[] => appWindows().filter((w) => dimmedWindows.has(w.id) && runtime.shellFrames(w.id).length > 0).map((w) => windowNameOf(w.id));
/** The cards whose whole page the person pressed for ("Review", or the answer of a card with boxes). */
const pagesAsked = new Set<string>();
/** Whether the window a docked card would stand in is drawn by MOSS's own shell. */
function shellDrawsOwn(): boolean {
  const w = frontAppWindow();
  return w !== undefined && runtime.shellFrames(w.id).length > 0;
}
async function showFallbackCard(cardId: string, asStrip = false): Promise<void> {
  const card = sealed.get(cardId);
  if (card === undefined) return;
  // What the person started is only ever docked in the window, while that is in front: never a card by itself over other apps.
  const own = isOwnChange(cardId), strip = asStrip || own;
  // The person's answer is on its way to the core: no card window for a card they just answered (a refusal arms it again).
  // MOSS's own shell draws it over its window (`ownCardsOf`), so it gets no window of its own, on this computer's screen or in the app's.
  if (leftToTheWindow({ own, shellDraws: shellDrawsOwn(), pressedFor: pagesAsked.has(cardId) })) { fallbacks.delete(cardId); log(`card: ${cardId} is the window's own to draw`); return; }
  // The window has only just started: looked at again when the net's own time is over.
  if (waitsForTheWindow({ own, shellDraws: shellDrawsOwn(), pressedFor: pagesAsked.has(cardId), safeMode: runtime.safeMode, waited: Date.now() - (cardArrived.get(cardId)?.at ?? 0) })) { fallbacks.arm(cardId); log(`card: ${cardId} waits for the window to draw it`); return; }
  if (!own && !headless && behindDialog(enginePlaces.get(cardId), shellDimmedWindows())) { fallbacks.delete(cardId); log(`card: ${cardId} waits behind what is open over its window`); return; }
  if (sealed.isAnswering(cardId)) { log(`card: the fallback card for ${cardId} was not drawn (its answer is on its way to the core)`); return; }
  // lane HS (B1): and only it draws one (the host never docks a strip: it has no window; a window never draws the island's).
  if (!fallbackHere(cardId)) { log(`card: ${strip ? "the window's strip" : "the fallback card"} for ${cardId} is another program's to draw (${enginePlaces.get(cardId)?.kind ?? "no place"})`); return; }
  const smokeFallback = SMOKE_SEALED_FALLBACK;
  // The acceptance run's real press (MOSS_TEST_SEALED_PRESS=1, a headless test-marked or unpackaged run only): the
  // fallback card is drawn OFFSCREEN (never shown, never on any screen), so the run can press its button with a trusted
  // DevTools input event and the answer goes the whole real way: the page's own gates, the app's signature with its
  // registered answer key, the core broker's proof check. Nothing else about the card or its gates changes.
  // Compile-time first (the test mark, or the acceptance build's), so a release build carries no part of it.
  const offscreenPress = (typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string") && headless && process.env.MOSS_TEST_SEALED_PRESS === "1";
  if (!offscreenPress && !fallbackMayShow({ headless: quiet, smokeFallback, testInput: (typeof __MOSS_TEST_BUILD__ === "string" && headless) || sealedInputAllowed({ packaged: app.isPackaged, headless }) })) {
    log(`card: ${strip ? "the window's strip" : "the fallback card"} for ${cardId} was not shown (headless)`);
    return;
  }
  // The names a card says come from the daemon's own list; a bot not listed yet is asked for once, briefly.
  if (card.bot !== undefined && !botNames.has(card.bot) && pair?.client !== undefined) await refreshBotNames(pair.client);
  // Stood down while the names were asked for (the card was answered, or moved to the island or a conversation), or open
  // already: no window, and never a second one. Every caller holds an entry for the card before it comes here.
  const held = fallbacks.get(cardId);
  if (held === undefined || (held.win !== undefined && !held.win.isDestroyed())) return;
  // A "not visible" report that armed the timer again while the names were asked for made a new entry: the strip's mark rides across.
  if (strip && held.strip !== true) held.strip = true;
  if (own && !headless && !mainWindowFront(mainState())) { fallbacks.delete(cardId); log(`card: the window's strip for ${cardId} waits until the window is in front`); return; }
  const mint = sealed.mint(cardId, "own");
  if (mint === undefined) return;
  const url = `moss-sealed://card/${encodeURIComponent(cardId)}/own?token=${encodeURIComponent(mint.token)}`;
  const dark = nativeTheme.shouldUseDarkColors;
  // A plain window of its own size (never the main window's plan: that one's minimum size is a whole app's, which is
  // what made this card a giant at the corner of the screen). It is sized by its page, within a range, and shown
  // without taking the focus.
  // The window's strip (lane RT, §3.5): the core's own card page docked inside MOSS Code's window, a child of it that moves
  // with it, for a card the router placed in this window while it shows another session (or none). The safety net's card
  // (no strip) stands at the screen's top corner away from the cursor, as before.
  // A headless or test run's card is never docked (nothing there is on a screen, and the press runs offscreen).
  // The window in front among the app's own (the main window or a session window): the strip is that window's.
  const front = strip ? frontAppWindow() : undefined, dock = headless || offscreenPress ? undefined : front;
  // The card is drawn at MOSS Code's text size, in a window as much larger or smaller.
  const points = (page: number): number => Math.round(page * textFactor());
  const win = new BrowserWindow({
    ...(dock !== undefined ? { parent: dock } : {}),
    width: points(FALLBACK_WIDTH), height: points(sealed.isSmall(cardId) ? FALLBACK_SMALL_HEIGHT : 280), useContentSize: true,
    minWidth: points(FALLBACK_WIDTH), maxWidth: points(FALLBACK_WIDTH), minHeight: points(fallbackFloor(cardId)), maxHeight: points(FALLBACK_MAX_HEIGHT),
    title: identity.productName, show: false, resizable: false, ...(own ? { movable: false } : {}), minimizable: false, maximizable: false, fullscreenable: false,
    // The card alone: no title bar, no chrome, a transparent window with the page's own rounded card in it (the island's look).
    frame: false, transparent: true, hasShadow: true,
    skipTaskbar: true, backgroundColor: "#00000000",
    webPreferences: webPreferences({ preload: join(here, "preload.cjs"), partition: UI_PARTITION, headless, offscreen: offscreenPress }),
  });
  followTextSize(win);
  watchWindow(win);
  win.on("closed", () => {
    const held = fallbacks.get(cardId);
    if (held?.win === win) fallbacks.delete(cardId);
    dimUnderCards();
    followFront();
  });
  // The card window counts as MOSS's own: clicking from the main window onto it, or back, is not leaving MOSS.
  for (const ev of ["focus", "blur", "show", "hide"] as const) win.on(ev as "focus", followFront);
  // Keep the fallback away from the cursor so a plugin can't time a click onto it (S3, check 3): place it within the
  // cursor's display's work area, at the top on the side the cursor is not on (the top is where a notification stands, and
  // where the page grows from as it fits), before showing it, never after, so it never appears first in its default place.
  try {
    const bounds = win.getBounds();
    if (dock !== undefined && own) {
      // The person's own: in the middle of the window, and it stays there when the window or the card changes its size.
      const before = [...fallbacks.values()].filter((f) => f.over === dock.id && f.win !== undefined && !f.win.isDestroyed() && f.win !== win).length;
      const middle = () => { if (!win.isDestroyed() && !dock.isDestroyed()) win.setBounds({ ...win.getBounds(), ...ownCardPlace(dock.getContentBounds(), win.getBounds(), before) }); };
      middle();
      win.on("resize", middle);
      for (const ev of ["resize", "move"] as const) dock.on(ev as "resize", middle);
      win.once("closed", () => { if (!dock.isDestroyed()) for (const ev of ["resize", "move"] as const) dock.removeListener(ev as "resize", middle); });
    } else if (dock !== undefined) {
      // The strip: at the top of the window's content, centred, each further strip card below the one before.
      const content = dock.getContentBounds();
      const below = [...fallbacks.values()].filter((f) => f.strip === true && f.win !== undefined && !f.win.isDestroyed() && f.win !== win).length;
      win.setBounds({ x: Math.round(content.x + Math.max(0, (content.width - bounds.width) / 2)), y: Math.round(content.y + 12 + below * 24), width: bounds.width, height: bounds.height });
    } else {
      const cursor = screen.getCursorScreenPoint();
      const display = screen.getDisplayNearestPoint(cursor);
      const area = display.workArea;
      const x = cursor.x < area.x + area.width / 2 ? area.x + area.width - bounds.width - 16 : area.x + 16;
      const y = area.y + 12;
      win.setBounds({ x: Math.round(x), y: Math.round(y), width: bounds.width, height: bounds.height });
    }
  } catch { /* best effort */ }
  // Bind the fallback's channel to its window's main frame once the page loads (B3): a plugin can't guess the
  // window's frame ids, and a frame from another window can't answer with this token.
  const overWindow = () => { const e = fallbacks.get(cardId); if (own && front !== undefined && e?.win === win) { e.over = front.id; dimUnderCards(); } };
  win.loadURL(url).then(async () => {
    const ours = () => fallbacks.get(cardId)?.win === win;
    const putAway = () => log(`card: ${strip ? "the window's strip" : "the fallback card"} for ${cardId} was put away before it was shown`);
    if (!ours() || !showable(win)) { putAway(); return; }
    const main = win.webContents.mainFrame;
    sealed.bindChannel(mint.token, `m:${main.processId}:${main.routingId}`);
    // What the page said of its height while it loaded came before its channel was bound and wasn't taken: read once now, before it shows,
    // so a card taller than the window's first size isn't cut.
    const shown = await readThenShow(win, { ours, fit: (height) => fitFallback(cardId, win, height), show: () => {
      if (offscreenPress) {
        log(`card: ${strip ? "the window's strip" : "the fallback card"} for ${cardId} (${card.kind}) is drawn offscreen for the test's press (not shown)`);
        overWindow();
        return;
      }
      if (!headless && strip && !mainWindowFront(mainState())) {
        win.close();
        fallbacks.delete(cardId);
        return;
      }
      log(`card: ${strip ? "the window's strip" : "the fallback card"} for ${cardId} (${card.kind}) is shown`);
      if (headless) {
        showInvisible(win);
        log(`window: shown invisible while headless (the sealed smoke's fallback card ${cardId}: opacity 0, ignores the mouse)`);
      } else win.showInactive();
      overWindow();
      restack();
    } });
    if (!shown) putAway();
  }).catch(() => { if (!win.isDestroyed()) win.close(); });
  held.win = win;
  held.token = mint.token;
}

/** A card's own window as tall as its page says (in the page's own pixels), within the range. */
function fitFallback(cardId: string, win: BrowserWindow, height: number): void {
  const [width] = win.getContentSize();
  const factor = textFactorOf(win.id);
  win.setContentSize(width ?? Math.round(FALLBACK_WIDTH * factor), Math.ceil(Math.min(FALLBACK_MAX_HEIGHT, Math.max(fallbackFloor(cardId), height)) * factor));
}

/** A window a test run shows so Chromium composites it (CDP input needs a compositing window), made invisible to the
 *  person first: fully transparent and deaf to the mouse, shown without focus. Test paths only; a real build never calls it. */
function showInvisible(win: BrowserWindow): void {
  try { win.setOpacity(0); } catch { /* a platform without window opacity */ }
  try { win.setIgnoreMouseEvents(true); } catch { /* best effort */ }
  win.showInactive();
}

/** The engine binary under the home (`engine install`'s answer), which the login item and every start use when there is one. */
let installedEngine: string | undefined;
/** The engine's placement under the home (`adoptHomeEngine`), run beside the first dial: every login command waits for it. */
let adopted: Promise<void> = Promise.resolve();
/** The login item's status the placement read: the first OS start uses it instead of asking the binary again. */
const adoptedStatus = new TakeOnce<AutostartStatus>();
/** The start `engine prepare` already asked the OS for (nothing answered), and how it went: the first OS start answers with it. */
const adoptedStart = new TakeOnce<LoginResult>();
/** Stopped once the app really quits (`will-quit`: a quit the person called off doesn't count): an `engine prepare` still running is told to start nothing (its SIGTERM). */
const prepareStop = new AbortController();
app.on?.("will-quit", () => { prepareStop.abort(); newSessionKey.close(); });
/** The dev profile's `engine prepare` found no login unit: the pair's first `autostart enable` is skipped (it registers none there). */
const adoptedNoUnit = new TakeOnce<boolean>();

function makePair(): Pair {
  let lastBotHolder = "";
  const bundled = locateDaemonBinary({ env, packaged, resourcesPath: process.resourcesPath });
  const p = new Pair({
    endpoint: daemonEndpoint(home),
    hello: () => {
      const token = readAppToken(home, env);
      // lane HS: the host's hello names its surface and its release (host-program.ts).
      return token === undefined ? undefined : program === "host" ? hostHello(token, app.getVersion(), MOSS_PROTOCOL_VERSION) : appHello(token, app.getVersion(), MOSS_PROTOCOL_VERSION, ownRelease);
    },
    // A test-marked build never registers a login item or starts the daemon through the OS (its core is started by
    // the test itself): no launcher.
    // lane HS: the host never starts the engine (the engine starts it; an app opening starts the engine, §3.1).
    // The home's copy once the placement beside the first dial is done (`afterAdopt`), else this app's own.
    ...(bundled !== undefined && program === "code" && typeof __MOSS_TEST_BUILD__ !== "string" ? { launcher: startClock.launcher(afterAdopt(adopted, () => cliLauncher({ binary: installedEngine ?? bundled, home, profile: identity.profile }), () => adoptedStatus.take(), () => adoptedStart.take(), () => adoptedNoUnit.take() === true)) } : {}),
    // The token goes only to this user's own daemon, which proves it holds it (lane C's protocol.prove): on Windows a
    // pipe's name is in a namespace every user shares.
    prove: { pid: process.pid },
    log,
    // One release for everything: behind the engine, the app updates itself before it connects (release.ts's `ReleaseCatchUp`).
    onBehind: (b) => catchUp.start(b.needs),
    // Ahead of the engine: only the release door is open; the app asks for its engine to be brought in.
    onAhead: async (client) => {
      await client.request("events.subscribe", { areas: ["release"] }).catch(() => undefined);
      await bringWatch.start(ownRelease, ownBundle);
    },
    onConnected: (client, hello) => {
      lastBotHolder = "";
      // On this release as the engine: whatever waited for it is done.
      bringWatch.done();
      // Unsaved work is told again on every connection (the engine's hold is the connection's), at once.
      unsavedReport.connected(client, hello.features);
      // This desktop's answer key, registered on every connection (lane H's `device.answerKey.set`), and tried again on a
      // growing wait while the core can't take it yet (try 8: a daemon whose links were still starting answered "not
      // served yet" once, nothing asked again, and every press on a card was refused). A press waits on it.
      keyRegistration?.stop();
      // Its first try reads the key from the OS's store before its first await: the time that takes is this step's.
      const keyBegan = Date.now();
      keyRegistration = new KeyRegistration(answerKey(), client, hello.device, () => pair.client === client, log);
      startClock.took("answer key read and signed", Date.now() - keyBegan);
      signedDevice = hello.device;
      // The pending cards, and their outcomes as they come: subscribed first, then listed (`subscribeThenListCards`: listed
      // first, a card raised the moment the core's parts came up was told to no connection, the upgrade pair's step 2).
      void refreshBotNames(client);
      void refreshMenuShard(client);
      sessionNames.clear();
      void client.request<{ sessions: SessionView[] }>("session.list", { kinds: ["coding", "agent"] })
        .then((all) => {
          if (pair.client !== client) return;
          const sessions = all.sessions.filter((s) => s.private !== true);
          for (const row of sessions) if (!sessionNames.has(row.id)) rememberSession(row);
          if (waiting.list(sessions)) tellBell();
          iconSessions.list(sessions);
          tellIconMenu();
        }).catch(() => undefined);
      // The session windows kept from the last run open again (once; a list that can't be read yet is tried on the next connection).
      void restoreSessionWindows(client);
      // The engine's placements are this connection's from its first subscription (it tells each card's place then, lane RT).
      enginePlaces.follow(client);
      // lane HS (the reviewer's S): a card resolved while the connection was down is dropped once the list says so, and the
      // third-party parts are decided again (they stood down for it).
      const knownBefore = sealed.pendingIds();
      void listCardsUntilRead(client, cardWaitingAtConnect, () => pair.client === client).then((listed) => {
        if (listed === undefined) return;
        const gone = sealed.dropUnlisted(knownBefore, listed);
        if (process.platform === "darwin" && !quiet && Notification.isSupported()) void takeLeft(Notification, cardOver((id) => sealed.isPending(id)));
        if (gone.length === 0) return;
        for (const id of gone) { enginePlaces.delete(id); pagesAsked.delete(id); replacer.forget(id); disarmFallback(id); heldOffFallbacks.delete(id); cardArrived.delete(id); cardPlaces.delete(id); windowDraws.delete(id); }
        ownChangeNotices.settle((id) => sealed.isPending(id));
        log(`card: ${gone.length} card(s) resolved while the connection was down, dropped`);
        if (program === "host") tellSurfaces();
        restack();
      });
      if (program === "code") privateChats.connected(client, hello.features?.includes(PRIVATE_CHATS_FEATURE) === true);
      // lane HS: once the registry is in, the mount applies; the host then says it is up.
      // A reading that fails (the engine answered later than 10 s) is asked again, on a growing wait, while this connection is the
      // app's; the first failure lets this setup return, as it did, and the window's mount is applied when a try succeeds.
      let firstFailed: () => void = () => {};
      const failedFirst = new Promise<void>((r) => { firstFailed = r; });
      const loading = loadWithRetry({
        load: async () => {
          await moveNotificationSettings(client).catch((err) => log(`pair: transferring notification settings failed: ${why(err)}`));
          await loadRegistry(client);
        }, waits: [1_000, 2_000, 4_000, 8_000, 15_000], current: () => pair.client === client,
        sleep: (ms) => new Promise<void>((r) => setTimeout(r, ms)), log, onFirstFailure: firstFailed,
      });
      return Promise.race([loading.then((ok) => ({ ok })), failedFirst.then(() => undefined)]).then((first) => {
        if (first?.ok === true) return mounted(client, hello);
        if (first === undefined) void loading.then((ok) => (ok && pair.client === client ? mounted(client, hello) : undefined)).catch((err) => log(`pair: the window's mount failed: ${why(err)}`));
        return undefined;
      });
    },
    onState: (s) => stateChanged(s),
    onStep: (step, ms) => startClock.took(`pair ${step}`, ms),
    // A newer copy of this program took over: this one asks about unsaved work before it leaves (`unsavedAllowed`), and stays if kept open.
    mayLeave: () => unsavedAllowed("update"),
    onDaemonQuit: (reason) => {
      log(`the daemon asked the app to quit (${reason})`);
      exitApp();
    },
  });
  // The MOSS Browser (lane L): the daemon drives its tabs over the pair. The protocol's tab owner names a plugin by
  // its `plugin` field, as the browser host's own contract does (lane L's `contract.ts`), so it passes through as is.
  p.handle("app.tab.open", async (params) => {
    const a = BROWSER_METHODS.appTabOpen.params.parse(params);
    return { tab: await (await browserHostMounted()).open(a) };
  });
  p.handle("app.panel.open", async (params) => ({ tab: await openPanelWindow(BROWSER_METHODS.appPanelOpen.params.parse(params), await browserHostMounted()) }));
  p.handle("app.tab.command", async (params) => {
    // lane HS: the engine's stream commands (a tab's pictures for the windows and the live picture), checked here.
    const stream = streamCommandOf(params);
    if (stream !== undefined) {
      if (stream.command.kind === "stream") log(`browser: the engine ${stream.command.on ? "starts" : "stops"} a tab's stream ${stream.command.stream} (${stream.command.codecs?.join(",") ?? "video"})`);
      return { result: await (await browserHostMounted()).command(stream.id, stream.command) };
    }
    const a = BROWSER_METHODS.appTabCommand.params.parse(params);
    return { result: await (await browserHostMounted()).command(a.id, a.command) };
  });
  p.handle("app.tab.list", async () => ({ tabs: (await browserHostMounted()).list() }));
  p.handle("app.browser.configure", async (params) => {
    await (await browserHostMounted()).configure(BROWSER_METHODS.appBrowserConfigure.params.parse(params));
    return { ok: true as const };
  });
  // The heartbeat (ruling R9): answered at once, from the main process, so a hung app goes unanswered.
  p.handle("app.ping", () => ({ ok: true }));
  // lane HS: the engine's requests to the host (host-runtime.ts).
  if (program === "host") installHostHandlers(p, hostDeps());
  // Desktop notifications for the bundled notifier (lane G): shown unless the app is in front showing that session.
  p.handle("app.notify", (params) => {
    const raw = (params ?? {}) as Record<string, unknown>;
    const parsed = APP_METHODS.appNotify.params.safeParse(raw);
    if (!parsed.success) throw new Error("app.notify needs an id and a title");
    rememberAbout(parsed.data.id, parsed.data.session);
    const r = notifications.notify({ ...parsed.data, ...(raw.urgent === true ? { urgent: true } : {}) }, front());
    return { ok: true, ...r };
  });
  p.handle("app.atDesk", () => ({ active: atDesk.active(headless ? undefined : powerMonitor.getSystemIdleTime(), screenIsLocked) }));
  p.handle("app.notify.close", (params) => {
    const id = (params as { id?: unknown } | undefined)?.id;
    notifications.close(typeof id === "string" ? id : undefined);
    // Said as the show is (its id, never its words): a headless run reads that the notifier took the banner down.
    log(`notify: closed (${typeof id === "string" ? id : "all"})`);
    return { ok: true };
  });
  // The user's look at what a window draws (`moss-core app screenshot`, capture.ts): Electron's own capture of the
  // window's page and the views over it, never the screen; nothing is shown, raised, focused or resized for it.
  const captureDeps: CaptureDeps = {
    windows: () => [
      ...(mainWindow !== undefined && !mainWindow.isDestroyed() ? [{ name: "main", win: mainWindow as unknown as WindowLike }] : []),
      ...[...surfaces.values()].map((s) => ({ name: captureName(s.id), win: s.win as unknown as WindowLike })),
    ],
    scaleOf: (bounds) => screen.getDisplayMatching(bounds).scaleFactor,
    fromBitmap: (bitmap, size) => nativeImage.createFromBitmap(bitmap, size),
  };
  p.handle("app.window.aside", (params) => {
    const { points } = APP_METHODS.appWindowAside.params.parse(params);
    const windows = appWindows().flatMap((win) => { const small = smallWindows.get(win.id); return small === undefined ? [] : [{ small, sourceId: () => win.getMediaSourceId() }]; });
    return answerAside({ points, platform: process.platform, windows, scaled: (at) => screen.screenToDipPoint(at) });
  });
  p.handle("app.window.capture", async (params) => {
    const parsed = APP_METHODS.appWindowCapture.params.safeParse(params);
    if (!parsed.success) throw new Error("app.window.capture needs a window: main, a surface's name, or all");
    return captureWindows(captureDeps, parsed.data);
  });
  // The user's navigation of the main window from a terminal (`moss-core app open`, `app where`, open.ts): the route its
  // own sidebar uses (the shell's act), then where it is; never a click or a key, never the window shown or moved.
  p.handle("app.window.open", async (params) => {
    const parsed = APP_METHODS.appWindowOpen.params.safeParse(params);
    if (!parsed.success) throw new Error(`app.window.open takes a target: ${OPEN_TARGETS}`);
    if (parsed.data.target?.startsWith("bot:") && pair.client !== undefined) await refreshBotNames(pair.client).catch(() => undefined);
    return openWindow({
      known: () => ({ bots: [...botNames.keys()].sort(), pages: [...new Set([...runtime.mainKeys(), ...runtime.appButtons().map((b) => b.id)])].sort() }),
      look: async (frames) => (await captureWindows(captureDeps, { window: "main", image: false, frames }).catch(() => ({ windows: [] }))).windows[0],
      state: () => (mainWindow !== undefined && !mainWindow.isDestroyed() ? shellStates.get(mainWindow.id) : undefined),
      act: (act) => { if (mainWindow !== undefined && !mainWindow.isDestroyed()) runtime.rootPartMessage(mainWindow.id, { type: "shell-act", act }); },
    }, parsed.data);
  });
  // A bot's look at a place in the app (`AppScreenshot`, render.ts): drawn in a render window the user never sees, one
  // at a time; or the main window as it is (never while Settings shows there).
  p.handle("app.window.render", async (params) => {
    const parsed = APP_METHODS.appWindowRender.params.safeParse(params);
    if (!parsed.success) throw new Error("app.window.render takes a target and a size");
    if (parsed.data.target.startsWith("bot:") && pair.client !== undefined) await refreshBotNames(pair.client).catch(() => undefined);
    return renders.run(() => renderPlace({
      known: () => ({ bots: [...botNames.keys()].sort(), pages: [...new Set([...runtime.mainKeys(), ...runtime.appButtons().map((b) => b.id)])].sort() }),
      open: (size, early) => openRenderWindow(size, captureDeps, early),
      look: async (frames) => (await captureWindows(captureDeps, { window: "main", image: true, frames }).catch(() => ({ windows: [] }))).windows[0],
      mainState: () => (mainWindow !== undefined && !mainWindow.isDestroyed() ? shellStates.get(mainWindow.id) : undefined),
      shrink: (png, edge) => {
        const img = nativeImage.createFromBuffer(Buffer.from(png, "base64"));
        const { width, height } = img.getSize();
        if (width === 0 || height === 0) return undefined;
        const k = edge / Math.max(width, height);
        const small = img.resize({ width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) });
        return { png: small.toPNG().toString("base64"), ...small.getSize() };
      },
    }, parsed.data));
  });
  p.handle("app.show", async (params) => {
    const parsed = APP_METHODS.appShow.params.safeParse(params);
    if (!parsed.success) throw new Error("app.show needs a place to show");
    if (program === "code" && parsed.data.what.kind === "session") {
      await openMenuDestination({ session: parsed.data.what.session });
      return { ok: true };
    }
    if (program === "code" && parsed.data.newSession && parsed.data.what.kind === "window") {
      await openMenuDestination({ newSession: true });
      return { ok: true };
    }
    return show(parsed.data.what);
  });
  // Every message from the daemon is checked against lane B's schemas before it changes anything.
  p.onNotification((method, params) => {
    // lane HS: a view's picture of a host's tab (`browser.view.open`'s stream), drawn in the panel that opened it.
    if (method === "picture.frame" && program === "code" && params !== null && typeof params === "object") { remoteViewsNow?.frame(params as never); floatNow?.frame(params as never); return; }
    if (program === "code") floatScreensNow?.notification(method, params);
    if (method !== CORE_EVENT_NOTIFICATION || params === null || typeof params !== "object") return;
    const type = (params as { type?: unknown }).type;
    if (type === "lease_changed" && program === "code") {
      const change = LeaseChangedEvent.safeParse(params);
      if (change.success) {
        // Renewing the same lease changes its expiry, but no words in Settings.
        const { heldBy, state } = change.data.lease;
        const key = JSON.stringify([heldBy, state === "unreachable"]);
        if (key !== lastBotHolder) refreshSettingsPart();
        lastBotHolder = key;
      }
    }
    if (type === "settings_changed" && program === "code") {
      const change = SettingsChangedEvent.safeParse(params);
      if (change.success) refreshSettingsPart();
      // What the Plugins page shows and no plugin event tells it of (an index, a pin, a picked folder): it hears the plugins' own events itself.
      if (change.success && change.data.ids.includes("neighbours")) refreshSettingsPart("moss/plugin-index");
    }
    // What Settings shows beside the list: the plugins, their tools' values and the look.
    if (program === "code" && (type === "plugin_changed" || type === "plugin_removed" || type === "tool_settings_changed" || type === "ui_settings_changed")) refreshSettingsPart();
    if (type === "ui_settings_changed") {
      const parsed = UiSettingsChangedEvent.safeParse(params);
      if (parsed.success) {
        runtime.setChoices(parsed.data.settings as never);
        refreshMenuLanguage();
        takeNewSessionKey(parsed.data.settings);
        applyThemeSource(parsed.data.settings.appearance);
      } else log("pair: ignored a ui_settings_changed event that isn't one");
    }
    // The engine's notices changed: the window's small pill reads them again (the main window only; the host draws none).
    // A key's origin or a sign-in changed (key sync: the engine announces each sign-in once after a quiet moment): the setup
    // guide's rows read again, once however many arrive.
    if (type === "plugin_auth_changed" && program === "code") {
      if (guideKeysTimer !== undefined) clearTimeout(guideKeysTimer);
      guideKeysTimer = setTimeout(() => {
        guideKeysTimer = undefined;
        if (mainWindow !== undefined && !mainWindow.isDestroyed()) runtime.rootMessage(mainWindow.id, { type: "core-keys" });
        // Settings' rows, the Plugins page and a session's connectors.
        for (const part of [SETTINGS_PART, "moss/plugin-index", "moss/panel"]) refreshSettingsPart(part);
      }, 250);
      (guideKeysTimer as { unref?: () => void }).unref?.();
    }
    if (type === "notice_changed" && program === "code") for (const w of appWindows()) runtime.rootMessage(w.id, { type: "core-notices" });
    if (type === "release_changed") {
      const parsed = ReleaseChangedEvent.safeParse(params);
      if (parsed.success) {
        releaseEvent(ownRelease, parsed.data);
      }
    }
    if (type === "plugin_changed" || type === "plugin_removed" || type === "plugin_found" || type === "plugin_ui_changed" || type === "methods_changed") scheduleReload();
    // A plugin's setting changed (its key only): a surface of its that says `when.setting` reads them again.
    if (type === "plugin_settings_changed") {
      const id = (params as { pluginId?: unknown }).pluginId;
      if (id === TEXT_SIZE_PLUGIN && pair.client) void readTextSize(pair.client);
      if (id === "moss/shell" && pair.client) void refreshMenuShard(pair.client);
      // The window's colour may be another one now: the bell's dot wears it.
      if (id === "moss/shell" && program === "code") for (const w of appWindows()) runtime.rootMessage(w.id, { type: "core-notices" });
      if (typeof id === "string" && runtime.surfaceEntries().some((w) => w.pluginId === id && (w.setting !== undefined || w.anySetting !== undefined))) {
        surfaceSwitches.read(id);
      }
    }
    if (type === "session_changed") {
      const row = (params as { session?: SessionView }).session;
      // (A private chat is no session of the bell's or the menus'.)
      if (row?.private === true) {
        privateChats.hear(row.id);
        // The engine tells no plugin's connection of one, the window's own parts' neither: those that draw the chat hear of it here.
        layerLinks.tell("sessions", params, PRIVATE_CHAT_PARTS);
      } else if (row) {
        rememberSession(row);
        if (waiting.hear(row)) tellBell();
        iconSessions.hear(row);
        tellIconMenu();
      }
    }
    if (type === "session_removed") {
      const id = (params as { id?: unknown }).id;
      if (typeof id === "string") {
        privateChats.gone(id);
        if (waiting.gone(id)) tellBell();
        floatNow?.sessionRemoved(id);
        keptWindows().forget(id);
        iconSessions.gone(id);
        tellIconMenu();
      }
    }
    if (type === "card_requested") {
      const parsed = CardRequestedEvent.safeParse(params);
      if (parsed.success) cardArrivedNow(parsed.data.card);
      else log("pair: ignored a card_requested event that isn't one");
    }
    // lane HS: the host's state, so a window lets the screen's parts go once a host owns them, and takes them back after.
    if (type === "host_changed") hostStatusHeard(params);
    if (type === "computers_at_work_changed") {
      const change = AtWorkChangedEvent.safeParse(params);
      if (change.success) { atWorkHeard = true; workNow(change.data.list); }
    }
    if (type === "computers_screen_use_changed" && program === "code") {
      const change = ScreenUseChangedEvent.safeParse(params);
      if (change.success) { screenUseHeard = true; screenUseNow(change.data); }
    }
    // lane HS: the host's tabs, for the panel that shows them while the window runs no pages.
    if (type === "tab_changed" && program === "code") { const t = TabChangedEvent.safeParse(params); if (t.success) remoteViews().tabChanged(t.data.tab); }
    if (type === "tab_closed" && program === "code") { const t = TabClosedEvent.safeParse(params); if (t.success) { remoteViews().tabClosed(t.data.id); floatNow?.tabClosed(t.data.id); } }
    if (type === "card_placed") {
      const parsed = CardPlacedEvent.safeParse(params);
      if (parsed.success) {
        // Ids and places only: the acceptance run reads where the router put each card.
        log(`router: ${parsed.data.card} placed ${parsed.data.place.kind}${"window" in parsed.data.place ? ` (${parsed.data.place.program} ${parsed.data.place.window})` : ""}${parsed.data.before !== undefined ? ` from ${parsed.data.before.kind}` : ""}`);
        enginePlaced(parsed.data.card, parsed.data.place);
      } else log("pair: ignored a card_placed event that isn't one");
    }
    if (type === "card_resolved") {
      const parsed = CardResolvedEvent.safeParse(params);
      if (parsed.success) {
        enginePlaces.delete(parsed.data.id);
        sealed.resolvedOutcome(parsed.data.id, parsed.data.outcome);
        disarmFallback(parsed.data.id);
        heldOffFallbacks.delete(parsed.data.id);
        if (program === "host") tellSurfaces(); // lane HS: the host's island comes back once no window holds a card
        restack(); // lane HS (R12): the overlays come back once no card is pending here
        cardArrived.delete(parsed.data.id);
        cardPlaces.delete(parsed.data.id);
        // What was written to go with an answer given in another place stays with the page that shows it, which says so.
        if (cardNotes.get(parsed.data.id) !== undefined) { log(`card: ${parsed.data.id} is over and its note didn't go`); cardNotes.drop(parsed.data.id); }
        tellBell();
        ownChangeNotifier.forget(parsed.data.id);
        ownChangeNotices.settle((id) => sealed.isPending(id));
        replacer.forget(parsed.data.id);
        windowDraws.delete(parsed.data.id);
        pagesAsked.delete(parsed.data.id);
        tellGuideAside();
        // A replacement of this desktop's answer key waits on its card: on the yes, the app keeps the new key.
        const client = pair.client;
        if (client !== undefined && signedDevice !== undefined && answerKeyValue?.pendingCard === parsed.data.id) {
          void answerKeyValue.resolved(client, signedDevice, parsed.data.id, parsed.data.outcome);
        }
      }
    }
    // The app's role sees the cards whole; the store's own copy feeds the sealed frames and the fallback. A card_pending
    // goes only to layers; the app hears card_requested. Nothing else here.
  });
  return p;
}

// lane HS: start. ------------------------------------------------------------------------------------------------
// The background host's glue (host-program.ts, host-runtime.ts, mount-plan.ts hold the decisions).
const tabFrames = new TabFrameSender((params) => pair?.client?.request("host.tab.frame", params, 10_000) ?? Promise.resolve(), Date.now, (line) => log(line));

/** The cards whose fallback this program stood down because the router placed them in another program (B1). */
const heldOffFallbacks = new Set<string>();
/** Whether this program keeps its own fallback card for a card (B1), from the router's placement and what it draws. */
function fallbackHere(cardId: string): boolean {
  // Pairing uses only the embedded confirmation in MOSS or Code's Devices page. Anything else the person started stands in this app's window when it is
  // placed there.
  if (isPairingCard(sealed.get(cardId))) return false;
  if (isOwnChange(cardId)) return ownChangeMayDock(program, sealed.get(cardId), enginePlaces.get(cardId));
  return fallbackMayDraw(enginePlaces.get(cardId), cardsHere());
}

/** lane HV: the host leaves by itself once its engine is gone for good (host-runtime.ts `EngineWatch`): armed from the host's
 *  first dial and at every loss of its connection, disarmed on a connection. A test-marked or acceptance build may shorten the
 *  wait (`MOSS_TEST_HOST_ENGINE_GONE_MS`, the host row's own check); a real build always waits HOST_ENGINE_GONE_MS. */
const hostEngineGoneMs: number = (typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string") && Number(process.env.MOSS_TEST_HOST_ENGINE_GONE_MS) > 0 ? Number(process.env.MOSS_TEST_HOST_ENGINE_GONE_MS) : HOST_ENGINE_GONE_MS;
const engineWatch: EngineWatch | undefined = program === "host"
  ? new EngineWatch({ boundMs: hostEngineGoneMs, after: (ms, fn) => { const t = setTimeout(fn, ms); return { cancel: () => clearTimeout(t) }; }, leave: () => hostDeps().leave(), log })
  : undefined;

function hostDeps(): HostRuntimeDeps {
  return {
    release: app.getVersion(), bundlePath: hostBundlePath(process.execPath, process.platform), safeMode,
    parts: () => ({ surfaces: surfaces.size, background: backgrounds.size, tabs: (browser?.list() ?? []).map((t) => t.id).slice(0, 1024) }),
    client: () => pair?.client,
    leave: () => { hostLock?.release(); exitApp(); },
    tabInput: (id, events) => browserHost().input(id, events),
    front: (front) => {
      if (front === engineFront) return;
      engineFront = front;
      log(`host: a window ${front ? "is" : "is no longer"} in front`);
      for (const s of surfaces.values()) if (s.stepsAside) applyVisibility(s);
      tellSurfaces();
    },
    apps: (running) => appsNow(running),
    log,
  };
}

let shardRead = 0;
async function refreshMenuShard(client: DaemonClient) {
  const item = tray;
  if (!item) return;
  const revision = ++shardRead;
  try {
    const data = await client.request<{ settings: { key: string; value?: unknown }[] }>("plugin.settings.get", { id: "moss/shell" }, 5000);
    const value = data.settings.find(s => s.key === "appearance.shard")?.value;
    if (item === tray && revision === shardRead) item.setShard(typeof value === "string" ? value : undefined);
  } catch { /* Keep the last known design while settings are unavailable. */ }
}

type MenuDestination = { session: string; panel?: Floating["of"] } | { newSession: true; /** The folder given from outside it is to start in (`handedFolder`). */ handed?: string };
const menuDestinations = new Map<number, MenuDestination>();
function sendMenuDestination(id: number, target: MenuDestination) {
  if ("session" in target) runtime.command(id, "open-session", {
    session: target.session,
    ...(target.panel?.kind === "page" ? { panel: "browser", page: target.panel.tab } : {}),
    ...(target.panel?.kind === "screen" ? { panel: "screen", computer: target.panel.computer, display: JSON.stringify(target.panel.display) } : {}),
  });
  else runtime.command(id, "open-new-session", target.handed !== undefined ? { handed: target.handed } : {});
}

// Files dropped on MOSS Code's icon or opened with it go into the message box of the session chosen last, unsent; a folder is offered for a
// new session. The box asks for its files (`files.handed`), when it is told and as it opens, so nothing is lost on a window that is only opening.
let openedWaiting: string[] = [];
let mayOpen = false;
let lastSession: string | undefined;
/** No session: they are for the box a new one is started from. */
let handedFiles: { session: string | undefined; paths: string[]; at: number } | undefined;
let handedFolder: { name: string; path: string } | undefined;
let handedCount = 0;
const HANDED_FOR_MS = 60_000;
const openedPaths = new OpenedPaths((paths) => { openedWaiting.push(...paths); void placeOpened().catch((err: unknown) => log(`opened: ${why(err)}`)); });
// Windows and Linux put them in this start's own arguments.
if (app.isPackaged && program === "code" && !quiet) openedPaths.add(pathsIn(process.argv));
async function placeOpened(): Promise<void> {
  if (openedWaiting.length === 0 || program !== "code" || quiet || !mayOpen) return;
  const win = await openMainWindow();
  // A window that is only opening says where it is in a moment; that brings us back here.
  const shown = win === undefined ? undefined : shellStates.get(win.id);
  if (win === undefined || shown === undefined || openedWaiting.length === 0) return;
  const { files, folders } = sorted(openedWaiting.splice(0));
  if (files.length > 0) {
    const session = (shown.tab.kind === "agent" ? shown.tab.id : undefined) ?? lastSession ?? iconSessions.rows(waiting.rows())[0]?.id;
    handedFiles = { session, paths: files, at: Date.now() };
    if (session === undefined) {
      // No session yet: they lie in the box a new one is started from.
      if (folders.length === 0) sendMenuDestination(win.id, { newSession: true });
      runtime.command(win.id, "files-handed-new");
    } else {
      await openMenuDestination({ session });
      const own = sessionWindows.windowOf(session);
      runtime.command(liveWin(own) ? own.id : win.id, "files-handed", { session });
    }
  }
  if (folders.length > 0) {
    handedFolder = { name: String(++handedCount), path: folders[0]! };
    sendMenuDestination(win.id, { newSession: true, handed: handedFolder.name });
  }
}
function takeHandedFiles(session: string | undefined): string[] {
  const h = handedFiles;
  if (h === undefined || h.session !== session) return [];
  handedFiles = undefined;
  return Date.now() - h.at < HANDED_FOR_MS ? h.paths : [];
}

async function openMenuDestination(target: MenuDestination) {
  if ("session" in target) {
    const own = sessionWindows.windowOf(target.session);
    if (liveWin(own)) { bringSessionWindow(own); if (target.panel !== undefined) sendMenuDestination(own.id, target); return; }
  }
  const win = await openMainWindow();
  if (!win) throw new Error("MOSS Code is not ready");
  if (shellStates.has(win.id)) sendMenuDestination(win.id, target);
  else menuDestinations.set(win.id, target);
}

/** A new session, from the menu bar or from the one key: here, or in MOSS Code through the engine from its host. */
async function openFromAnywhere(target: MenuDestination): Promise<void> {
  if (program !== "host") return openMenuDestination(target);
  const client = pair?.client;
  if (!client) throw new Error("Not connected");
  await client.request("host.menu", { action: "open-code", ...target }, 60_000);
}

const sayKeyTaken = (taken: boolean): void => void pair?.client?.request("ui.keyTaken", { taken }, 10_000).catch((err: unknown) => log(`keys: the engine wasn't told about the key: ${why(err)}`));
const newSessionKey = new SystemKey({
  taken: sayKeyTaken,
  register: (key, press) => globalShortcut.register(key, press), unregister: (key) => globalShortcut.unregister(key),
  press: () => void openFromAnywhere({ newSession: true }).catch((err: unknown) => log(`keys: a new session didn't open: ${why(err)}`)),
});
/** Held by the program with the menu bar icon, so never in a headless, preview or test run. */
let wantedKey: string | undefined;
function takeNewSessionKey(settings: { newSessionKey?: UiSettings["newSessionKey"] }): void {
  wantedKey = systemKey(settings.newSessionKey, process.platform);
  if (tray !== undefined && !quiet && devCopy === undefined) newSessionKey.set(wantedKey);
}

let codePanel: CodePanel | undefined;
function withCodePanel<A extends { open?(): void }>(item: AppTray<A>) {
  if (runtime.safeMode) return item;
  codePanel = new CodePanel(here, () => pair?.client, sends, async session => {
    await openFromAnywhere(session === undefined ? { newSession: true } : { session });
  });
  codePanel.language = () => runtime.language;
  codePanel.stopWork = stopWork;
  codePanel.atWork = atWorkRows;
  return item.withPanel(codePanel);
}

function takeCodeTray(): void {
  if (quiet || typeof __MOSS_TEST_BUILD__ === "string" || leaving || shuttingDown) return;
  tray = withCodePanel(new AppTray<import("./tray-menu").TrayActions>(join(here, "icons"), { open: () => void openMainWindow(), quit: () => void requestQuit("tray"), restart: (s) => void restart(s), managePlugins: () => void openPage("plugins"), line: (ref) => runTrayLine(ref), toggleFourFingerTap: () => setFourFingerTap(!prefs.fourFingerTap), toggleSoundMute: () => setSoundMuted(!prefs.soundMuted), stopWork }, log));
  trayState = { safeMode: runtime.safeMode, strings: runtime.coreStrings(), soundMuted: prefs.soundMuted };
  syncFourFingerTap();
  refreshTray();
  // (The dev copy takes no key of the whole system: it is the installed MOSS's.)
  if (devCopy === undefined) newSessionKey.set(wantedKey);
  const client = pair?.client;
  if (client !== undefined) { void refreshMenuShard(client); void readAtWork(client); }
}

function releaseCodeTray(): void {
  tray?.destroy();
  tray = trayState = codePanel = undefined;
  newSessionKey.close();
  fourFingerTap?.stop();
}

function hostTrayActions(): HostTrayActions {
  const menu = (action: "open-moss" | "open-code") => void pair?.client?.request("host.menu", { action }, 10_000).catch((err: unknown) => log(`host: ${action} failed: ${why(err)}`));
  return {
    open: () => menu("open-code"),
    openMoss: () => menu("open-moss"),
    openCode: () => menu("open-code"),
    stopEverything: () => void requestQuit("tray"),
    safeMode: () => void leaveFor(hostDeps(), "safe-mode"),
    line: (ref) => runTrayLine(ref),
    toggleFourFingerTap: () => setFourFingerTap(!prefs.fourFingerTap),
    toggleSoundMute: () => setSoundMuted(!prefs.soundMuted),
    stopWork,
  };
}

/** "Stop everything" from the host's menu, with the warning when something is mid-work (a headless run takes the test's
 *  answer, MOSS_TEST_QUIT_CHOICE, and never shows a dialog). */
async function hostStopEverything(): Promise<void> {
  const outcome = await stopEverything(hostDeps(), async (working) => {
    if (headless) return process.env.MOSS_TEST_QUIT_CHOICE !== "cancel";
    const w = midWorkWarning(working, runtime.coreStrings());
    const r = await dialog.showMessageBox({ type: "warning", message: w.message, detail: w.detail, buttons: w.buttons, defaultId: 0, cancelId: 0, noLink: true });
    return r.response === 1;
  }).catch((err: unknown) => { log(`host: stop everything failed: ${why(err)}`); return "kept" as const; });
  log(`host: stop everything: ${outcome}`);
}

// The app hears settings_changed. Send only a refresh signal to its own Settings part, never the event or values.
function refreshSettingsPart(pluginId: string = SETTINGS_PART): void {
  runtime.pluginMessage(pluginId, { type: "api-event", pluginId, method: CORE_EVENT_NOTIFICATION, params: { type: "moss.settings.invalidate" } });
}

/** The hello's mount, once the registry is in: the parts this process runs follow it; the host then says it is up. A
 *  window hears the host's state from then on (`host_changed`). */
async function mounted(client: DaemonClient, hello: { mount?: MountList }): Promise<void> {
  helloMount = hello.mount;
  if (program === "code") {
    await client.request("events.subscribe", { areas: ["host", "browser"] }, 5_000).catch((e: unknown) => { log(`browser: the tab events refused (${why(e)}); the host's state only`); return client.request("events.subscribe", { areas: ["host"] }, 5_000); }).catch(() => undefined);
    await client.request("events.subscribe", { areas: ["computers"] }, 5_000).catch(() => undefined);
    await client.request("events.subscribe", { areas: ["devices"] }, 5_000).catch(() => undefined);
    void readScreenUse(client);
    refreshSettingsPart();
    // The state now (S2): a change between the hello and the subscription is not missed. An older engine has no read.
    hostStatusHeard(await client.request("host.status", {}, 5_000).catch(() => undefined));
  }
  applyMount();
  helloMountApplied = true;
  for (const done of [...helloMountWaiters]) done();
  if (program === "host") await sayHostReady(client, hostDeps());
}

/** MOSS Code's panel over the host's tabs (the window half of the browser; browser/remote-view.ts), made on first use. */
let remoteViewsNow: RemoteViews | undefined;
function remoteViews(): RemoteViews {
  remoteViewsNow ??= new RemoteViews({
    clipboardText: async () => clipboard.readText(),
    request: (method, params) => (pair?.client === undefined ? Promise.reject(new Error("no daemon")) : pair.client.request(method, params, 10_000)),
    makeViewport: () => {
      return electronRemoteViewport({ preload: join(here, "..", "..", BROWSER_ASSETS.preload.out), html: join(here, "..", "..", BROWSER_ASSETS.html.out) }, { log, testPress: viewportPressSeam, takeOver: () => nativeText(runtime?.coreStrings())("browser.take-over") });
    },
    log,
  });
  return remoteViewsNow;
}

// What the side panel shows live, in a small window above the other apps (float/): one at a time, asked for by a window's shell.
let floatNow: FloatingPicture | undefined;
let floatScreensNow: RemoteScreens | undefined;
/** The screen the person just brought back from the small window: that press is the panel's to watch it again, once. */
let screenBack: { computer: string; display: number; until: number } | undefined;
const floats = canFloat({ platform: process.platform, wayland: session_ === "wayland" });
function floating(): FloatingPicture {
  if (floatNow !== undefined) return floatNow;
  const ask = <T = unknown>(method: string, params: unknown, timeoutMs = 10_000): Promise<T> => (pair?.client === undefined ? Promise.reject(new Error("MOSS Code isn't connected.")) : pair.client.request<T>(method, params, timeoutMs));
  const screens = floatScreensNow = new RemoteScreens({ request: ask });
  const live = floatNow = new FloatingPicture({
    request: ask, screens, log,
    tab: (id) => remoteViews().tab(id),
    waits: (session) => waiting.waits(session),
    makeWindow: (f, name, hooks) => electronFloatWindow(f, name, hooks, {
      webPreferences: webPreferences({ preload: join(here, "preload.cjs"), partition: UI_PARTITION, headless: false, offscreen: false }),
      watch: (win) => { floatWindows.add(win); win.on("closed", () => floatWindows.delete(win)); watchWindow(win); },
      headless,
      near: () => workAreaAt(undefined),
    }),
    back: (f, to) => {
      if (to === "panel" && f.of.kind === "screen") screenBack = { computer: f.of.computer, display: f.of.display.id, until: Date.now() + 15_000 };
      void openMenuDestination({ session: f.session, ...(to === "panel" ? { panel: f.of } : {}) }).catch((err: unknown) => log(`float: MOSS Code didn't come forward: ${why(err)}`));
    },
    told: (_now, problem) => tellFloating(undefined, problem),
  });
  screens.onData((session, bytes) => live.data(session, bytes));
  screens.onEnd((session, reason) => live.screenOver(session, reason));
  return live;
}
const floatWindows = new Set<BrowserWindow>();
/** The floating window's page, and it alone, watches the screen it was opened for. */
const fromFloat = (e: { sender: Electron.WebContents; senderFrame: Electron.WebFrameMain | null }): boolean => [...floatWindows].some((w) => !w.isDestroyed() && w.webContents === e.sender && e.senderFrame === w.webContents.mainFrame);
ipcMain.handle("moss:float-watch", (e) => (fromFloat(e) && floatNow !== undefined ? floatNow.watch() : { ok: false, why: "There is no screen to show." }));
ipcMain.handle("moss:float-write", (e, session: unknown, bytes: unknown) => { if (fromFloat(e) && floatNow?.holds(session) === true && bytes instanceof Uint8Array) return floatScreensNow?.write(session, bytes); });
ipcMain.on("moss:float-consumed", (e, session: unknown, bytes: unknown) => { if (fromFloat(e) && floatNow?.holds(session) === true && typeof bytes === "number") floatScreensNow?.consumed(session, bytes); });
/** Each shell hears whether its panel's picture can float here, what floats now, and why the last press came to nothing. */
function tellFloating(only?: number, problem?: string): void {
  const now: Floating | undefined = floatNow?.now;
  for (const w of appWindows()) if (only === undefined || w.id === only) runtime.rootPartMessage(w.id, { type: "floating", ...(floats.can ? {} : { cannot: floats.why }), ...(now === undefined ? {} : { now }), ...(problem === undefined ? {} : { problem }) });
}
/** The windows that go small while an agent works with this screen (small-window.ts), by their id, and who has the screen now. */
const smallWindows = new Map<number, SmallWindow>();
let screenUses: ScreenUse[] = [];
let screenUseHeard = false;
let screenUsed = false;
/** Where the island draws was last said so, while an agent works with the screen. */
let cardSaid = "null";
/** The sign that names the agent (OpenSky's) stands at the top of the screen, where the island opens a card: it goes below what the island draws. */
function sayScreenCard(): void {
  const island = screenUsed ? [...surfaces.values()].find((s) => s.cards && !s.win.isDestroyed() && s.win.isVisible() && s.regions.length > 0) : undefined;
  const at = island === undefined ? null : drawnAt(island.win.getContentBounds(), island.regions);
  const card = at === null || process.platform !== "win32" ? at : screen.dipToScreenRect(island!.win, at);
  const said = JSON.stringify(card);
  if (said === cardSaid) return;
  cardSaid = said;
  void pair?.client?.request("computers.screenCard", { card }, 5_000).catch(() => { cardSaid = "unsaid"; });
}
function screenUseNow(now: { list: ScreenUse[]; small: boolean }): void {
  screenUsed = now.list.length > 0;
  // (A new user of the screen may be a new OpenSky, which hasn't heard where the island is.)
  if (screenUsed && cardSaid !== "null") cardSaid = "unsaid";
  sayScreenCard();
  screenUses = now.small ? now.list : [];
  followScreenUse();
}
/** Who has it when the window connects; an event that came first is newer. An older engine doesn't say. */
async function readScreenUse(client: DaemonClient): Promise<void> {
  screenUseHeard = false;
  const r = COMPUTERS_METHODS.computersScreenUse.result.safeParse(await client.request("computers.screenUse", {}, 5_000).catch(() => undefined));
  if (!screenUseHeard && pair.client === client) screenUseNow(r.success ? r.data : { list: [], small: true });
}
function smallWindowOf(win: BrowserWindow): SmallWindow {
  const had = smallWindows.get(win.id);
  if (had !== undefined) return had;
  const id = win.id;
  const made = new SmallWindow(win, {
    platform: process.platform, area: (b) => screen.getDisplayMatching(b).workArea,
    tell: (on) => { log(`window: ${on ? "small while an agent works with the screen" : "at its own size again"}`); runtime.rootPartMessage(id, { type: "small", on }); },
    leftFullScreen: (then) => { win.once("leave-full-screen", then); }, shown: () => headless || win.isVisible(),
  });
  smallWindows.set(id, made);
  win.once("closed", () => { made.closed(); smallWindows.delete(id); });
  // One that comes out of the Dock, or is shown again, while the agent still works.
  for (const ev of ["restore", "show"] as const) win.on(ev as "show", followScreenUse);
  return made;
}
/** Each window against what it shows now. (Wayland places no window and keeps none above the others; no agent has the screen there either.) */
function followScreenUse(): void {
  if (!floats.can) return;
  for (const win of appWindows()) {
    if (screenUses.length === 0 && !smallWindows.has(win.id)) continue;
    const shows = shellStates.get(win.id);
    smallWindowOf(win).follow(useShown(screenUses, { session: shows?.tab.kind === "agent" && shows.dialog === undefined ? shows.tab.id : undefined }));
  }
}
/** With no window of MOSS Code's left, nothing is there to lead back to. */
function floatWithoutWindow(): void {
  if (floatNow?.now !== undefined && appWindows().length === 0) floatNow.close();
}

/** `host_changed`, or `host.status`'s answer: the window's mount follows; a host the engine gave up on is said once. */
function hostStatusHeard(params: unknown): void {
  const p = (params ?? {}) as { state?: unknown; gaveUp?: unknown };
  if (typeof p.state !== "string") return;
  hostStateNow = p.state as HostState;
  if (hostStateNow !== "running" && hostStateNow !== "safe-mode") floatNow?.lost("pages");
  hostGaveUp = p.state === "absent" && p.gaveUp === true;
  applyMount();
  // B2 (never nowhere): a fallback held off for a card on the island is this window's again once nothing draws the island.
  for (const id of [...heldOffFallbacks]) if (sealed.isPending(id) && fallbackHere(id) && heldOffFallbacks.delete(id)) void armFallback(id);
  if (!hostGaveUp) { hostDownNoticed = false; return; }
  if (hostDownNoticed || program !== "code") return;
  hostDownNoticed = true;
  const strings = runtime.coreStrings();
  const title = translate(strings, "moss.core.host-down.title");
  const body = translate(strings, "moss.core.host-down.body");
  // One plain notice, silent; a headless run shows none and says so.
  if (quiet || !Notification.isSupported()) { log(`host: the engine gave up starting the host (the notice not shown: ${quiet ? "headless" : "no notifications"})`); return; }
  log("host: the engine gave up starting the host (the notice shown)");
  try { new Notification({ title, body, silent: true }).show(); } catch { /* the desktop has no notifications */ }
}

/** The dev copy, as the installed MOSS's host comes and goes: whose island and pill it is, and which of its programs shows the cards. */
function followInstalled(): void {
  followInstalledHost((up) => {
    if (program === "host") log(up ? "host: the installed MOSS runs: this one keeps its island and pill away" : "host: the installed MOSS doesn't run: this one shows its island and pill");
    if (installedUp === (installedUp = up)) return;
    applyMount();
    if (tray !== undefined) syncFourFingerTap();
    for (const id of [...heldOffFallbacks]) if (sealed.isPending(id) && fallbackHere(id) && heldOffFallbacks.delete(id)) void armFallback(id);
  });
}

/** Applies the mount plan now: the screen's surfaces, the background parts, the pages, and whose menu-bar icon. */
function applyMount(): void {
  // The preview is one window whatever the engine's hello and a host's state say: no island, no pill, no background part, no pages, no menu-bar icon.
  const next = preview ? PREVIEW_PLAN : mountPlan(program, helloMount, hostStateNow, islandGone());
  const was = mountNow;
  mountNow = next;
  // Said on the first mount the engine's hello brings, and on every change after.
  if (!mountSaid || JSON.stringify(was) !== JSON.stringify(next)) { mountSaid = true; log(`mount: ${JSON.stringify(next)}`); }
  if (runtime !== undefined) { syncSurfaces(); syncBackgrounds(); }
  if (next.browser && browser === undefined) startBrowser();
  if (!next.browser && browser !== undefined) {
    try { browser.shutdown(); } catch (err) { log(`browser: shutdown failed: ${why(err)}`); }
    browser = undefined;
  }
  if (program === "code") syncCodeTray(next, tray !== undefined, takeCodeTray, releaseCodeTray);
  // The window half of the browser: with no pages here, the panel shows the host's tabs (their list read once now).
  if (program === "code") {
    const remote = !next.browser;
    if (remote && was?.browser !== false) {
      void pair?.client?.request("browser.tabs", {}, 10_000).then((r) => { for (const t of ((r as { tabs?: unknown[] }).tabs ?? [])) { const p = TabView.safeParse(t); if (p.success) remoteViews().tabChanged(p.data); } }).catch(() => undefined);
    }
    remoteViews().enable(remote);
  }
}
// lane HS: end. ----------------------------------------------------------------------------------------------------

/** The answer key (a headless run's in memory: it never touches the OS's store) and the no-prompt rule's limits: an
 *  unpackaged app keeps it in memory alone (S4: no Keychain or keyring dialog from a dev build), and a Linux whose
 *  safeStorage would fall back to `basic_text` — no secret store at all — keeps it in memory, said once (S3). */
let answerKeyValue: AnswerKey | undefined;
/** This connection's registration of the answer key (`KeyRegistration`): replaced on every connection. */
let keyRegistration: KeyRegistration | undefined;
/** How long a press on a card waits for the answer key to be registered before it says "Couldn't confirm". */
const PRESS_REGISTER_WAIT_MS = 8_000;
function answerKey(): AnswerKey {
  if (answerKeyValue === undefined) {
    // A test-marked build never reaches safeStorage (the login keychain on macOS): its key is in memory.
    // The acceptance's kept key (a file beside its throwaway keychain FILE), so a test app that quits and opens again,
    // or an upgraded one, registers the same key: a test-marked build or the source acceptance's build (both
    // compile-time marks, inline: a release build has none of this branch), headless only, and only an absolute path.
    if ((typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string") && headless && isAbsolute(process.env.MOSS_TEST_ANSWER_KEY ?? "")) {
      answerKeyValue = new AnswerKey(fileVault(process.env.MOSS_TEST_ANSWER_KEY!), log);
    // The dev copy is unpackaged but keeps its key in the OS's store as a packaged app does (apps/moss answer-key.ts
    // `vaultChoice` says why): its restarts and updates register the same key, so the engine asks nothing.
    } else if (typeof __MOSS_TEST_BUILD__ === "string" || headless || (!app.isPackaged && devCopy === undefined)) answerKeyValue = new AnswerKey(memoryVault("none"), log);
    else if (process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text") {
      log("answer key: this environment's secret store is plain text (no Secret Service); the key stays in memory");
      answerKeyValue = new AnswerKey(memoryVault("none"), log);
    } else answerKeyValue = new AnswerKey(safeStorageVault(join(app.getPath("userData"), "answer-key"), safeStorage), log);
    // lane HS: the host registers and signs with its own program's key (ruling C), MOSS Code with the device's single key.
    if (program === "host") answerKeyValue.program = "host";
  }
  return answerKeyValue;
}

/** The default keys of the running plugins' commands (plugin-keys.ts), refilled with the registry. */
const pluginKeys = new PluginKeys(process.platform);
pluginKeys.onSet = (size) => log(`keys: ${size} command key(s) bound`);

let reloadTimer: ReturnType<typeof setTimeout> | undefined;
function scheduleReload(): void {
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => {
    const c = pair.client;
    if (c !== undefined) void loadRegistry(c).catch((err) => log(`pair: reloading the registry failed: ${why(err)}`));
  }, 200);
}

let registryRetry: ReturnType<typeof setTimeout> | undefined;
let registryRetryMs = 2_000;
/** The wait before asking again while the registry is still opening: short at first (a cold start opens it in a second or
 *  two), growing to a few seconds. */
let openingRetryMs = 250;
/** True once the registry is known to be open and nothing fills the window: the app is in safe mode, or the daemon's plugin
 *  list is not the empty one it gives while opening (it always has bundled plugins) and its UI list has stayed empty over
 *  several asks in a row (a plugin host restarting after an upgrade answers an empty UI list for a moment). The root shows
 *  "Nothing fills this window" only then. */
let registryReady = false;
let emptyAnswers = 0;
/** Plugins with UI in the registry the runtime holds. */
let heldUi = 0;
const registryReads = new RegistryReadOrder();
const optional = new OptionalCalls(log);

/** The registry and the user's choices, on every connection (state is the core's: a reconnect rebuilds from it). A
 *  method the daemon doesn't serve yet leaves its part at the defaults (no plugin layers, default choices) instead of
 *  failing the whole setup: the rest shows, and the call is asked again with a growing wait (up to 30 s), and at once
 *  on `methods_changed` or a plugin event. The events are subscribed to BEFORE the first read, so the nudge the daemon's
 *  registry sends when it finishes opening can't fall between a read and the subscription; and an empty answer while the
 *  daemon's own list is empty too (and the app is not in safe mode) means the registry is still opening, so it is asked
 *  again soon. */
async function loadRegistry(client: DaemonClient): Promise<void> {
  clearTimeout(registryRetry);
  // `approvals` too: the cards (`card_requested`, `card_resolved`) are that area's, and an app that didn't subscribe to it
  // was never told of a card (the acceptance run's first card-arrival check found it).
  // `surfaces` (lane RT): where the engine's router places each card (`card_placed`).
  // A new connection's router starts the book afresh before its events can come (it is followed already, at the connection's
  // first subscription); a registry reload on the same one keeps what its events said.
  enginePlaces.follow(client);
  void readAtWork(client);
  await client.request("events.subscribe", { areas: [...APP_EVENT_AREAS] }).catch(() => undefined);
  void reportPresence().then(() => client.request<unknown>("card.placement", {})).then((raw) => {
    const r = SURFACES_METHODS.cardPlacement.result.safeParse(raw);
    if (r.success && pair.client === client) for (const p of r.data.placements) enginePlaced(p.card, p.place, "snapshot");
  }).catch(() => undefined);
  if (pair.client !== client) return;
  const acceptSnapshot = registryReads.begin();
  // The list supplies source labels and the empty-answer check. It needs no result
  // from the other three calls, and all four belong to the same snapshot.
  const [ui, settingsRaw, statusRaw, list] = await Promise.all([
    optional.call(client, "plugin.ui"),
    optional.call(client, "ui.settings"),
    client.request<unknown>("pair.status").catch(() => undefined),
    client.request<{ plugins?: unknown }>("plugin.list").catch(() => undefined),
  ]);
  void pluginKeys.refresh((method, params) => client.request(method, params ?? {})).catch((err) => log(`keys: reading the commands' keys failed: ${why(err)}`));
  const views = ui !== null && typeof ui === "object" && Array.isArray((ui as { plugins?: unknown }).plugins) ? (ui as { plugins: unknown[] }).plugins : [];
  const settings = UiSettings.safeParse(settingsRaw);
  if (!settings.success && settingsRaw !== undefined) log("pair: the daemon's UI settings aren't valid; the defaults apply");
  const status = statusRaw === undefined ? undefined : PairStatus.safeParse(statusRaw);
  // An older daemon, or the fake: the view's own fields, else the defaults.
  const rows = Array.isArray(list?.plugins) ? (list.plugins as { id?: unknown; source?: unknown }[]) : [];
  const listed = rows.length;
  const extras = Object.fromEntries(rows.filter((p) => typeof p?.id === "string").map((p) => [p.id as string, { source: p.source === "bundled" ? "bundled" : p.source === "dev" ? "dev" : "installed" } as UiPluginExtras]));
  // The next plugin change can finish its read while this one waits for the list.
  if (pair.client !== client || !acceptSnapshot()) return;
  // A read that didn't parse keeps the source as it is (a bad read is not the user choosing System).
  if (settings.success) applyThemeSource(settings.data.appearance);
  if (status?.success === true && status.data.safeMode) runtime.setSafeMode(true);
  const plugins = readUiPlugins(views, extras, log);
  const gate = gateAnswer({ ui: plugins.length, listed, safeMode: runtime.safeMode, held: heldUi, emptyBefore: emptyAnswers });
  emptyAnswers = gate.emptyAnswers;
  registryReady = gate.ready;
  // A transient empty answer (plugin hosts restarting) leaves the working shell, and its drafts, as it is.
  if (gate.apply) {
    runtime.setRegistry(plugins);
    heldUi = plugins.length;
    // A plugin that no longer shows UI keeps no layer connection: its parts are gone from the window with it.
    layerLinks.closeGone(new Set(plugins.map((p) => p.id)));
  } else log("pair: an empty UI list while a shell is showing; keeping it until it lasts");
  runtime.setChoices((settings.success ? settings.data : { picks: [], lists: [] }) as never);
  refreshMenuLanguage();
  if (gate.apply && engineAway.takeBack()) runtime.engineBack();
  if (settings.success) {
    // An engine that has just come up hears again what was said before it.
    if (tray !== undefined && newSessionKey.isTaken !== undefined) sayKeyTaken(newSessionKey.isTaken);
    takeNewSessionKey(settings.data);
  }
  // The switches of the plugins' windows are read again (one changed while away sent no event here); until then the last ones hold.
  surfaceSwitches.again(runtime.surfaceEntries().filter((w) => w.setting !== undefined || w.anySetting !== undefined).map((w) => w.pluginId));
  void readTextSize(client);
  syncSurfaces();
  syncBackgrounds();
  log(`layers: ${plugins.length} plugin(s) with UI`);
  startClock.at("layers listed");
  const again = (ms: number, what: string): void => {
    registryRetry = setTimeout(() => {
      const c = pair.client;
      if (c !== undefined) void loadRegistry(c).catch((err) => log(`pair: ${what} failed: ${why(err)}`));
    }, ms);
  };
  if (ui === undefined || settingsRaw === undefined) {
    again(registryRetryMs, "asking for the registry again");
    registryRetryMs = Math.min(registryRetryMs * 2, 30_000);
  } else registryRetryMs = 2_000;
  // No UI while not in safe mode: the shell isn't there yet (the registry still opening, or its plugins starting), so ask
  // again with a growing wait, until it is (a nudge from the daemon asks at once).
  if (plugins.length === 0 && !runtime.safeMode) {
    log(`pair: no plugin has UI yet; asking again in ${openingRetryMs} ms`);
    if (ui !== undefined && settingsRaw !== undefined) again(openingRetryMs, "asking for the opening registry again");
    openingRetryMs = Math.min(openingRetryMs * 2, 4_000);
  } else openingRetryMs = 250;
  void maybeWelcome(client);
}

// ------------------------------------------------------------------------------------------------
// The core's own pages in the main window's root: the welcome setup guide and safe mode's plugin manager (§5.8)
// ------------------------------------------------------------------------------------------------

let corePage: CorePage | null = null;
/** The plugin and key the key dialog is for, set only by the door's `ui.secret`; gone when the page closes. */
let keyTarget: { target: KeyTarget; session: string; shown?: boolean } | undefined;
/** Where an app before the engine kept the guide's setup (2026-11-20) noted it done or skipped: carried over once, as the
 *  engine's own `setup.dismiss`, then removed. */
const welcomeFlag = () => join(app.getPath("userData"), "welcome-done");

const pageDeps = {
  client: () => pair?.client,
  lang: () => runtime.language,
  openExternal: async (url: string) => {
    // A headless run opens nothing on the screen.
    if (quiet) log(`open: would open a page in the browser (${new URL(url).host})`);
    else await shell.openExternal(url);
  },
  // The guide finished: the window lands on the coding side, a new code session when there's none (the shell's own act).
  checkpoint: (step?: unknown) => {
    if (guideProgress.current !== "finished") guideProgress.save(step);
    return guideProgress.current;
  },
  welcomeDone: (first?: { model: string; effort?: string }) => {
    guideProgress.save("finished");
    if (mainWindow !== undefined && !mainWindow.isDestroyed()) {
      runtime.rootPartMessage(mainWindow.id, { type: "shell-act", act: { kind: "go", target: { page: "start" } } });
      if (first) runtime.rootPartMessage(mainWindow.id, { type: "command", name: "setup-model", args: first });
    }
  },
  page: () => corePage,
  noticesMayFloat: () => !sealed.anyPending(),
  waiting: () => [...ownCardRows(), ...waiting.rows()],
  ownNotices: {
    rows: () => lostWork.rows((which) => nativeText(runtime.coreStrings())("notices.work-lost", { which })),
    take: (what: "seen" | "dismiss", id?: string) => lostWork.take(what, id),
  },
  openSession: (id: string) => { if (id.startsWith(OWN_CARD_ROW)) openOwnCard(id.slice(OWN_CARD_ROW.length)); else void mainWindowAt(id); },
  noticesRead: (any: boolean, unseen: boolean) => {
    if (any === noticesAny && unseen === noticesUnseen) return;
    noticesAny = any;
    noticesUnseen = unseen;
    tellNotices();
  },
  closePage: () => {
    corePage = null;
    keyTarget = undefined;
  },
  keyTarget: () => (corePage === "key" ? keyTarget : undefined),
  registryReady: () => registryReady,
  environment: () => hostname().split(".")[0],
  unverified: () => pair.state.kind === "unverified",
  daemonDown: () => pair.stuck !== undefined || pair.state.kind === "unavailable" || pair.state.kind === "unverified",
  noRoom: () => { const missing = startRoomMissing(home); return missing === undefined ? undefined : roomText(missing); },
  engineAway: () => engineAway.away,
  releaseNotice,
  // "Switch now" restarts the engine under a panel that holds unsaved work: the same one question first; a press is a fresh ask.
  switchNow: () => void (async () => { updateConsent.fresh(); if (await updateConsent.mayGo()) await bringWatch.switchNow(); })(),
  retryEngine: () => void bringWatch.retry(),
  installUpdate: () => catchUp.press(),
};

/** Shows one of the core's pages in the main window (opening it if need be). */
async function openPage(page: CorePage): Promise<void> {
  corePage = page;
  const win = await openMainWindow();
  if (win !== undefined) runtime.rootMessage(win.id, { type: "core-page", page });
  if (win !== undefined) runtime.rootMessage(win.id, { type: "core-page-aside", aside: guideAsideNow });
}

/** A later look while the engine's home-copy offer waits for its answer. */
let welcomeRetry: ReturnType<typeof setTimeout> | undefined;

/** The setup guide opens by itself while the engine says this home isn't set up for a first reply (no provider, or no
 *  default model) and the person hasn't skipped it, in this app or in MOSS (`setup.state`, the engine's). */
async function maybeWelcome(client: DaemonClient): Promise<void> {
  if (runtime.safeMode || corePage !== null) return;
  let state: { ready: boolean; dismissed: boolean } | undefined;
  try {
    state = await client.request<{ ready: boolean; dismissed: boolean }>("setup.state", {});
    // An app before the engine held this noted the guide done or skipped in its own folder: the engine's now.
    if (existsSync(welcomeFlag())) {
      if (!state.ready && !state.dismissed) state = await client.request<{ ready: boolean; dismissed: boolean }>("setup.dismiss", { dismissed: true });
      try { rmSync(welcomeFlag(), { force: true }); } catch { /* it is only read once more */ }
    }
  } catch {
    // An older engine (no `setup.state`): the rule it had, no provider signed in; a daemon that can't list them, no guide.
    if (existsSync(welcomeFlag())) return;
    try {
      if (anyReady(await listProviders(client, runtime.language))) return;
    } catch {
      return;
    }
    state = { ready: false, dismissed: false };
  }
  // A checkpoint is a manual resume position. An update never reopens a ready home.
  if (!guideOpens(state) || guideProgress.current === "finished") return;
  // The engine's offer to copy an old install's home comes first: the guide waits until it is answered.
  const copyOffered = [...homeCopyCards].some((id) => cardArrived.has(id));
  if (copyOffered) {
    if (welcomeRetry === undefined) welcomeRetry = setTimeout(() => { welcomeRetry = undefined; if (pair.client !== undefined) void maybeWelcome(pair.client); }, 5_000);
    return;
  }
  if (!state.ready) log("welcome: this home isn't set up for a first reply; the setup guide opens");
  await openPage("welcome");
}

/** The engine went while a window was showing: said over it once it lasts, and the windows are drawn anew by the next one (`loadRegistry`). */
const engineAway = new EngineAway({
  later: (fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t); },
  changed: () => { for (const w of appWindows()) runtime.rootMessage(w.id, { type: "respot" }); },
});

function stateChanged(s: PairState): void {
  // What the placement read at launch is for the first start only: once an engine answered (connected, ahead or behind: an update's
  // engine swap comes through the last two), a later start asks the OS afresh.
  if (engineAnswered(s.kind)) { adoptedStatus.clear(); adoptedStart.clear(); adoptedNoUnit.clear(); }
  // Through a release switch the engine goes away and the new one comes up: watched (release.ts `BringWatch.connection`).
  bringWatch.connection(s.kind === "connected" || s.kind === "ahead" || s.kind === "behind");
  // The layers' connections go with the pair's; each opens again on its plugin's next call.
  updateConsent.reset();
  engineAway.said(s.kind);
  if (s.kind !== "connected") { workNow([]); screenUseNow({ list: [], small: true }); }
  if (s.kind !== "connected") { layerLinks.closeAll(); unsavedReport.disconnected(); floatScreensNow?.connectionLost(); floatNow?.lost("engine"); }
  // A new connection asks the daemon afresh: the earlier run of empty answers and its waits don't carry over.
  else {
    emptyAnswers = 0;
    openingRetryMs = 250;
  }
  log(`pair: ${s.kind}${s.kind === "unavailable" ? ` (${s.reason})` : ""}`);
  startClock.at(`pair ${s.kind}`);
  // lane HV: an engine on the other end (on its release, or older and serving the release door only) is the host's engine.
  engineWatch?.connected(s.kind === "connected" || s.kind === "ahead");
  // The root draws "Starting MOSS…" until the shell comes; once the pair has gone a long time with no daemon (and
  // again when one comes), it is asked to draw again, so it says so instead.
  for (const w of appWindows()) runtime.rootMessage(w.id, { type: "respot" });
  const status = pairStatusLine(s, pair.stuck !== undefined, runtime.coreStrings());
  tray?.show({ safeMode: runtime.safeMode, strings: runtime.coreStrings(), atWork: atWorkRows, ...(status !== undefined ? { status } : {}) });
}

/** The daemon asks the app to open a window or a place in it (§3.1, lane B's `app.show`), checked against its schema. */
async function show(what: { kind: string; url?: string; section?: string; item?: string; bot?: string }): Promise<{ ok: true }> {
  if (what.kind === "url" && typeof what.url === "string") {
    const url = new URL(what.url);
    if (quiet) log(`open: would open a page in the browser (${url.host})`);
    else if (url.protocol === "https:" || url.protocol === "http:") await shell.openExternal(url.toString());
    return { ok: true };
  }
  const win = await openMainWindow();
  if (win === undefined) return { ok: true };
  if (what.kind === "settings") runtime.command(win.id, "open-settings", { ...(what.section !== undefined ? { section: what.section } : {}), ...(what.item !== undefined ? { item: what.item } : {}) });
  if (what.kind === "bot" && what.bot !== undefined) runtime.command(win.id, "open-bot", { bot: what.bot });
  return { ok: true };
}

/** A part asks to open a place in the main window (the island's Usage and Devices tabs open Settings there). */
async function openFor(pluginId: string, target: OpenTarget): Promise<void> {
  // A bot's conversation is MOSS's to show: the host has no window, and the engine starts MOSS when it isn't running.
  if (program === "host" && target.kind === "bot") {
    log(`open: a bot's conversation for ${pluginId}`);
    // (A bot's one conversation has this id: the engine's `mainSessionIdFor`.)
    await pair?.client?.request("host.menu", { action: "open-moss", session: `b_${pluginIdToSegment(target.bot)}` }, 30_000);
    return;
  }
  log(`open: ${target.kind}${target.kind === "settings" && target.section !== undefined ? ` ${target.section}` : ""} for ${pluginId}`);
  await show(target);
}

/** Quit (§3.1): says what would stop, offers Hand over and quit, then stops both halves. */
/** The panels (in every window) that hold work the person has not saved, by the title they show: the ONE source of that fact in the app
 *  (`UiRuntime.heldTitles`, from each frame's `useHoldAwake`). What Quit and the app's own restart ask about, and what an install's gate reads. */
/** A test's one answer to the unsaved-work question (the quit seam below): set for the one quit it asks for. */
let testQuitAnswer: QuitChoice | undefined;
const heldPanels = (): string[] => [...(runtime?.heldTitles() ?? [])];
const unsavedPanels = (): string[] => [...heldPanels(), ...Array.from({ length: privateChats.size }, () => nativeText(runtime?.coreStrings())("dialog.private-chat"))];

/** One question for the whole app before it quits or restarts: it names every panel that holds unsaved work, in any window, and Keep open
 *  cancels. Nothing held: no question. A logout or a shutdown (`shuttingDown`, on macOS, Windows and Linux alike) never asks (the system would only kill the app waiting on
 *  a card), and a headless run answers from MOSS_TEST_QUIT_CHOICE (cancel keeps the app; anything else quits). True: go on. */
async function unsavedAllowed(source: string, ends = false): Promise<boolean> {
  return mayLeave({
    strings: runtime?.coreStrings(), shuttingDown: shuttingDown || signalled, source, ends, titles: source === "update" || source === "restart" ? unsavedPanels() : heldPanels(), log,
    // A private chat's copies go with it.
    kept: privateChats.size > 0 ? [] : runtime?.keptTitles() ?? [],
    ask: async (q) => {
      if (preview) return "quit";
      if (testQuitAnswer !== undefined) return testQuitAnswer;
      if (headless) return process.env.MOSS_TEST_QUIT_CHOICE === "cancel" ? "cancel" : "quit";
      const r = await dialog.showMessageBox({ type: "question", message: q.message, detail: q.detail, buttons: q.buttons.map((b) => b.label), defaultId: 0, cancelId: 0, noLink: true });
      return q.buttons[r.response]?.id ?? "cancel";
    },
  });
}

async function requestQuit(source: string): Promise<void> {
  if (leaving) return;
  const ends = source === "os" && systemEnds(systemEndsAt, Date.now());
  if (!(await unsavedAllowed(source, ends))) { systemEndsAt = 0; return; }
  if (program === "code" && !ends && !shuttingDown) await keepBeforeQuit();
  // lane HS: the host never quits the pair: the OS's quit (a logout) is a leave on purpose, the menu's is "stop everything".
  if (program === "host") { if (source === "tray") await hostStopEverything(); else await leaveFor(hostDeps(), "quit-everything"); return; }
  // lane HS: with a background host owning the screen, quitting MOSS Code quits this window's program alone: the engine,
  // the host and the bots keep working (spec §3.1). It says that it goes: what stands on the screen only while MOSS runs goes with it. Stand-in until the pair is retired (lanes RT, RL, then HS).
  if (program === "code" && mountNow.tray === "none" && pair?.client !== undefined) { await privateChats.end(pair.client); log(`quit (${source}): MOSS Code only (the engine and the host keep working)`); if (!ends) await pair.quit(false, 2_000); exitApp(); return; }
  if (ends) { log(`quit (${source}): the system ends the app (the engine is not told to quit)`); exitApp(); return; }
  const client = pair?.client;
  let status: unknown, answers = true;
  try {
    status = client === undefined ? undefined : await client.request<unknown>("pair.status", {}, 3_000);
  } catch {
    answers = false;
  }
  // A status that isn't one falls back to a plain Quit.
  const q = quitQuestion(status, runtime?.coreStrings());
  let choice: QuitChoice = "quit";
  if (q.ask) {
    if (preview) choice = "quit";
    else if (headless) {
      const env = process.env.MOSS_TEST_QUIT_CHOICE;
      choice = env === "handover" || env === "cancel" ? env : "quit";
    } else {
      const r = await dialog.showMessageBox({ type: "question", message: q.message, detail: q.detail, buttons: q.buttons.map((b) => b.label), defaultId: 0, cancelId: q.buttons.length - 1, noLink: true });
      choice = q.buttons[r.response]?.id ?? "cancel";
    }
  }
  log(`quit (${source}): ${choice}`);
  if (choice === "cancel") return;
  // (An engine that has just not answered isn't waited for once more: it deletes them by itself, at its next start at the latest.)
  if (answers) await privateChats.end(client);
  if (client !== undefined) await pair.quit(choice === "handover");
  // With an update downloaded, the Quit installs it (the pair has stopped: nothing runs), without starting the app again.
  if (await installs.quitting()) return;
  exitApp();
}

/** Leaves on purpose for a restart (into safe mode or out of it), telling the daemon first (§3.1). */
async function restart(safe: boolean): Promise<void> {
  if (!(await unsavedAllowed("restart"))) return;
  if (program === "code") { await keepBeforeQuit(); await privateChats.end(pair.client); }
  await pair.exiting("restart");
  const rest = process.argv.slice(1).filter((a) => a !== "--safe-mode" && !a.startsWith("--moss-started-by="));
  app.relaunch({ args: [...rest, ...(safe ? ["--safe-mode"] : [])] });
  exitApp();
}

function exitApp(): void {
  leaveApp();
  ways.exit();
}

/** Everything of leaving but the exit itself (an update's install quits the app its own way). */
function leaveApp(): void {
  leaving = true;
  keptNow?.flush(); // (`app.exit` tells nobody `will-quit`.)
  floatNow?.close();
  unsavedReport.stop();
  installs.stop();
  updater?.stop();
  try {
    browser?.shutdown();
  } catch (err) {
    log(`browser: shutdown failed: ${why(err)}`);
  }
  pair?.stop();
  tray?.destroy();
  tray = undefined;
  // The trackpad's frames come on a thread of the system's own: they end before the app does, or one could arrive while it is torn down.
  fourFingerTap?.stop();
}

// ------------------------------------------------------------------------------------------------
// Windows
// ------------------------------------------------------------------------------------------------

/** The core's last Theme choice (applied again when a render's override lets go). */
let coreThemeSource: unknown;
/** CI only (hang-stack.ts): a mark before and after a native call, set when a test build's hang watch starts; a no-op otherwise. */
let nativeMark: (text: string) => void = () => {};
/** A marked headless build's render scheme (MOSS_TEST_APPEARANCE_FILE), while it holds one; never set in a real build. */
let testThemeOverride: "dark" | "light" | undefined;

/** A window that opens before the core has said its Theme choice opens in the last one, and doesn't change under the start page. */
function openInLastLook(): void {
  if (!headless && coreThemeSource === undefined && previewAppearance === undefined) nativeTheme.themeSource = readLastLook(app.getPath("userData"));
}

/** The Theme choice, on every window at once (live). Setting the same value again is a no-op, and "system" keeps following the OS. */
function applyThemeSource(value: unknown): void {
  coreThemeSource = value;
  if (value !== undefined && !headless) keepLastLook(app.getPath("userData"), themeSourceOf(value));
  const override = typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string" ? testThemeOverride : undefined;
  // The preview's command may pin the window to light or dark (its pictures); any other value follows the core's Theme choice as ever.
  const pinned = previewAppearance === "light" || previewAppearance === "dark" ? previewAppearance : undefined;
  const next = pinned ?? override ?? themeSourceOf(value);
  if (nativeTheme.themeSource !== next) {
    nativeMark(`before nativeTheme.themeSource = ${next}`);
    nativeTheme.themeSource = next;
    nativeMark(`after nativeTheme.themeSource = ${next}`);
  }
}

// The text size (text-size.ts): one factor on the windows below and every frame in them.
/** MOSS Code's own windows, by id: the main window, the session windows and the app's own card windows. The island, the pill, the floating
 *  picture and a render window (a bot's look at the app, at the size it asked for) aren't among them. */
const textWindows = new Set<number>();
let placesAgain: ((windowId: number) => void) | undefined;
const textFactor = (): number => (program === "code" ? TEXT_FACTORS[prefs.textSize ?? "default"] : 1);
/** The windows a phone watches a panel in, by id: drawn larger, so what it says is sharp there. */
const panelFactors = new Map<number, number>();
/** Those windows by their tab. */
const panelWindows = new Map<string, BrowserWindow>();
const textFactorOf = (windowId: number): number => panelFactors.get(windowId) ?? (textWindows.has(windowId) ? textFactor() : 1);
/** Called as a window is made, before its page loads: the page's preload asks for the factor at once. */
function followTextSize(win: BrowserWindow): void {
  const id = win.id;
  textWindows.add(id);
  win.on("closed", () => textWindows.delete(id));
}
ipcMain.on(TEXT_FACTOR_NOW, (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  event.returnValue = win === null ? 1 : textFactorOf(win.id);
});
// The page is drawn anew: what stands over it is put where its parts are now, and once more when frames of other processes have been laid out too.
ipcMain.on(TEXT_FACTOR_TAKEN, (event) => {
  const id = BrowserWindow.fromWebContents(event.sender)?.id;
  if (id === undefined || !textWindows.has(id)) return;
  placesAgain?.(id);
  setTimeout(() => { if (textWindows.has(id)) placesAgain?.(id); }, 300).unref?.();
});

/** What a window tells its page in the page's own pixels (its width, the room its buttons take), and what stands beside the page in points (its
 *  buttons): both by the factor. */
function windowAtTextSize(win: BrowserWindow): void {
  const id = win.id;
  const factor = textFactorOf(id);
  runtime.setTextFactor(id, factor);
  runtime.setWindowWidth(id, win.getContentBounds().width / factor);
  if (process.platform === "darwin") runtime.setFrameMetrics(id, { top: TITLE_BAR_HEIGHT, start: buttonsRoom(factor), end: 0 });
  else if (process.platform === "linux" && session_ === "wayland") runtime.setFrameMetrics(id, { top: TITLE_BAR_HEIGHT, start: 0, end: 0 }); // the system frame carries the window buttons
}

/** The person's choice, on every window at once. */
function applyTextSize(size: TextSize): void {
  if (program !== "code" || size === (prefs.textSize ?? "default")) return;
  const { textSize: _was, ...rest } = prefs;
  prefs = size === "default" ? rest : { ...rest, textSize: size };
  writePrefs(prefsFile(), prefs, log);
  const factor = textFactor();
  log(`window: the text size is ${size}`);
  for (const win of appWindows()) {
    win.webContents.send(TEXT_FACTOR, factor);
    windowAtTextSize(win);
    if (process.platform === "darwin") win.setWindowButtonPosition(trafficLights(TITLE_BAR_HEIGHT, factor));
    // A window that is small while an agent works with the screen has a least size of its own meanwhile.
    if (smallWindows.get(win.id)?.small !== true) {
      const least = leastSize(sessionWindows.sessionOf(win) === undefined ? MAIN_WINDOW_MIN : SESSION_WINDOW_MIN, factor);
      win.setMinimumSize(least.width, least.height);
    }
    webViews.factorChanged(win.id);
  }
  colourWindowButtons();
  for (const [cardId, card] of fallbacks.entries()) {
    const win = card.win;
    if (win === undefined || win.isDestroyed()) continue;
    const width = Math.round(FALLBACK_WIDTH * factor), height = win.getContentSize()[1] ?? 0;
    // The most first when it grows, the least first when it shrinks: a window is never asked for a size outside its own range.
    win.setMinimumSize(1, 1);
    win.setMaximumSize(width, Math.round(FALLBACK_MAX_HEIGHT * factor));
    win.setContentSize(width, height);
    win.setMinimumSize(width, Math.round(fallbackFloor(cardId) * factor));
    win.webContents.send(TEXT_FACTOR, factor);
  }
}

/** The choice as the engine has it: Settings, a phone and the `moss` command all write it there. */
let textSizeRead = 0;
async function readTextSize(client: DaemonClient): Promise<void> {
  if (program !== "code") return;
  const revision = ++textSizeRead;
  try {
    const r = await client.request<{ settings?: { key: string; value?: unknown }[] }>("plugin.settings.get", { id: TEXT_SIZE_PLUGIN }, 10_000);
    if (revision === textSizeRead && pair.client === client) applyTextSize(textSizeIn(r.settings));
  } catch { /* The last known size stays while the settings can't be read. */ }
}

/** The window's own buttons, where the system draws them over the page: in the look's colours, as high as the title bar. */
function colourWindowButtons(): void {
  const buttons = windowButtons({ platform: process.platform, acrylic: process.platform === "win32" && windowsHasAcrylic(osRelease()), wayland: session_ === "wayland", textFactor: textFactor(), ...windowColours(nativeTheme.shouldUseDarkColors) });
  if (buttons !== undefined) for (const win of appWindows()) win.setTitleBarOverlay(buttons);
}

function syncAppearance(): void {
  nativeMark("before syncAppearance");
  const raw = process.platform === "darwin" || process.platform === "win32" ? systemPreferences.getAccentColor() : "";
  runtime?.setAppearance(nativeTheme.shouldUseDarkColors ? "dark" : "light", raw === "" ? undefined : systemAccentFromOs(raw));
  // The window's own buttons keep the colour they were given: a window that was open when the look changed is told the new one.
  colourWindowButtons();
  nativeMark("after syncAppearance");
}

/** macOS: a Dock icon only while a window shows (never in a headless run). */
function syncActivation(): void {
  if (process.platform !== "darwin" || headless) return;
  const floating = new Set([...[...surfaces.values()].map((s) => s.win), ...floatWindows]);
  const regular = appIsRegular(BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed()).map((w) => ({ visible: w.isVisible(), surface: floating.has(w) })));
  app.setActivationPolicy(regular ? "regular" : "accessory");
}

/** Shows the main window as an ordinary window. The app is an accessory (no Dock icon) while nothing shows, and a window
 *  an accessory app shows can come up over another app's full-screen space; so the app is made a regular one FIRST, then the
 *  window shows (it takes its own place in a desktop space, and the OS brings that space forward). Only the pill, the island
 *  and the cards float. */
/** The window `showMainWindow` is showing on CI's virtual display: the one exemption from "shown while headless" there. */
let shownHere: BrowserWindow | undefined;
function showMainWindow(win: BrowserWindow): void {
  if (invisible !== undefined) {
    if (invisible === "shown") showInvisible(win);
    return;
  }
  if (shownOnXvfb) {
    shownHere = win;
    win.showInactive();
    return;
  }
  if (headless) return;
  if (process.platform === "darwin") app.setActivationPolicy("regular");
  win.setVisibleOnAllWorkspaces(false);
  win.show();
  syncActivation();
}

/** The bots' looks at the app (`app.window.render`), one at a time. */
const renders = new RenderQueue();
/** The render windows open now (one at most), destroyed at quit if one is still there. */
const renderWindows = new Set<BrowserWindow>();
app.on?.("before-quit", () => { for (const w of renderWindows) if (!w.isDestroyed()) w.destroy(); });

/** How long a panel nobody watches stays, with nothing unsaved in it. */
const PANEL_IDLE_MS = 5 * 60_000;
/** The longest side a panel's picture has. */
const PANEL_PIXELS = 2400;

/** One panel of a session, alone in a window that is never shown, as a tab a phone watches and uses (`app.panel.open`). A render window to the
 *  runtime: no card is answered in it. `viewport` is the panel's size in points; it is drawn up to twice as large. */
async function openPanelWindow(a: { id: string; session: string; panel: string; title: string; viewport: { width: number; height: number } }, host: BrowserHost) {
  const there = panelWindows.get(a.id);
  const factor = (there === undefined ? undefined : panelFactors.get(there.id)) ?? Math.max(1, Math.min(2, PANEL_PIXELS / Math.max(a.viewport.width, a.viewport.height)));
  const viewport = { width: Math.round(a.viewport.width * factor), height: Math.round(a.viewport.height * factor) };
  if (there !== undefined && !there.isDestroyed()) {
    // Drawn already: the same one, with what is in it, in the new size.
    runtime.setWindowWidth(there.id, a.viewport.width);
    return host.resize(a.id, viewport);
  }
  const win = new BrowserWindow({
    show: false, width: viewport.width, height: viewport.height, useContentSize: true, frame: false, skipTaskbar: true, paintWhenInitiallyHidden: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#262626" : "#FFFFFF",
    webPreferences: { ...webPreferences({ preload: join(here, "preload.cjs"), partition: UI_PARTITION, headless: true, offscreen: true }), offscreen: { useSharedTexture: false, deviceScaleFactor: 1 } },
  });
  const id = win.id;
  panelFactors.set(id, factor);
  panelWindows.set(a.id, win);
  renderWindows.add(win);
  runtime.openWindow(id, { material: "none", render: true, session: a.session, onlyPanel: a.panel });
  runtime.setTextFactor(id, factor);
  runtime.setWindowWidth(id, a.viewport.width);
  runtime.setFrameMetrics(id, { top: 0, start: 0, end: 0 });
  const idle = setInterval(() => { if (host.idle(a.id) > PANEL_IDLE_MS && !runtime.windowHolds(id) && !win.isDestroyed()) win.destroy(); }, 30_000);
  win.on("closed", () => {
    clearInterval(idle);
    panelWindows.delete(a.id);
    runtime.closeWindow(id);
    for (const kept of [shellStates, shellTabCounts, dimmedWindows, cardDims, panelFactors]) kept.delete(id);
    renderWindows.delete(win);
  });
  try {
    const tab = host.draw({ id: a.id, owner: { kind: "plugin", plugin: a.panel.slice(0, a.panel.indexOf("#")) }, window: win, title: a.title, viewport });
    await win.loadURL("moss-core://app/?render=1");
    log(`panel: ${a.panel} drawn for another device, ${viewport.width}x${viewport.height}`);
    return tab;
  } catch (err) {
    if (!win.isDestroyed()) win.destroy();
    throw err;
  }
}

/** A render window (render.ts): a hidden, offscreen copy of the main window at a content size, its core page loaded.
 *  Never shown, never the main window; no focus, no mouse, no keys, muted; the runtime knows it as a render window, so
 *  a card's sealed element there is a placeholder and nothing it says counts. */
async function openRenderWindow(size: { width: number; height: number }, deps: CaptureDeps, early?: (destroy: () => void) => void): Promise<RenderHandle> {
  const win = new BrowserWindow({
    show: false, width: size.width, height: size.height, useContentSize: true, frame: false, focusable: false, skipTaskbar: true,
    paintWhenInitiallyHidden: true, backgroundColor: nativeTheme.shouldUseDarkColors ? "#262626" : "#ECECEC",
    webPreferences: webPreferences({ preload: join(here, "preload.cjs"), partition: UI_PARTITION, headless: true, offscreen: true }),
  });
  renderWindows.add(win);
  // Reachable from the first moment: a load that hangs is destroyed at the render's timeout.
  early?.(() => { if (!win.isDestroyed()) win.destroy(); });
  const id = win.id;
  win.setIgnoreMouseEvents(true);
  win.webContents.setAudioMuted(true);
  win.webContents.on("before-input-event", (event) => event.preventDefault());
  runtime.openWindow(id, { material: "none", render: true });
  if (process.platform === "darwin") runtime.setFrameMetrics(id, { top: TITLE_BAR_HEIGHT, start: 80, end: 0 });
  const lines: RenderConsoleLine[] = [];
  win.webContents.on("console-message", (event) => {
    const e = event as unknown as { level?: unknown; message?: unknown; frame?: { origin?: string; url?: string } | null };
    if ((e.level !== "error" && e.level !== "warning") || typeof e.message !== "string" || lines.length >= RENDER_CONSOLE_MAX) return;
    let plugin = "";
    try { const u = new URL(e.frame?.url ?? e.frame?.origin ?? ""); if (u.protocol === "moss-plugin:") plugin = u.host; } catch { /* no frame */ }
    if (plugin === "") return;
    lines.push({ plugin: plugin.slice(0, 256), level: e.level, message: e.message.replace(/\s+/g, " ").slice(0, 500) });
  });
  win.on("closed", () => {
    runtime.closeWindow(id);
    shellStates.delete(id);
    shellTabCounts.delete(id);
    dimmedWindows.delete(id);
    cardDims.delete(id);
    renderWindows.delete(win);
  });
  try {
    await win.loadURL("moss-core://app/?render=1");
  } catch (err) {
    if (!win.isDestroyed()) win.destroy();
    throw err;
  }
  log(`render: a render window ${size.width}x${size.height} opened (hidden, offscreen) as window ${id}`);
  return {
    state: () => shellStates.get(id),
    act: (act) => { if (!win.isDestroyed()) runtime.shellMessage(id, { type: "shell-act", act }); },
    capture: (frames) => captureOne(deps, "render", win as unknown as WindowLike, { window: "render", image: true, frames }, size),
    frameCount: () => (win.isDestroyed() || win.webContents.mainFrame === null ? 0 : win.webContents.mainFrame.framesInSubtree.length),
    console: () => lines,
    close: () => { if (!win.isDestroyed()) win.destroy(); },
  };
}

async function openMainWindow(): Promise<BrowserWindow | undefined> {
  // lane HS: the host never has a window; "open" from it is the engine's (host.menu opens MOSS Code).
  if (!mountNow.mainWindow) return undefined;
  if (mainWindow !== undefined && !mainWindow.isDestroyed()) {
    if (!headless && mainWindow.isMinimized()) mainWindow.restore();
    showMainWindow(mainWindow);
    if (!headless) mainWindow.focus();
    return mainWindow;
  }
  openInLastLook();
  const dark = nativeTheme.shouldUseDarkColors;
  const plan = mainWindowPlan({
    platform: process.platform,
    acrylic: process.platform === "win32" && windowsHasAcrylic(osRelease()),
    title: previewBanner !== undefined ? `${identity.productName} · ${previewBanner}` : devCopyTitle(identity.productName, devCopy),
    dark,
    ...windowColours(dark),
    wayland: session_ === "wayland",
    textFactor: textFactor(),
    webPreferences: webPreferences({ preload: join(here, "preload.cjs"), partition: UI_PARTITION, headless: headless && invisible === undefined, offscreen: args.capture !== undefined }),
  });
  const win = new BrowserWindow(plan.options);
  mainWindow = win;
  const id = win.id;
  followTextSize(win);
  watchWindow(win);
  runtime.openWindow(id, { material: plan.material });
  windowAtTextSize(win);
  win.on("resize", () => runtime.setWindowWidth(id, win.getContentBounds().width / textFactorOf(id)));
  // A private chat goes with its window, without a question.
  let closing = false;
  win.on("close", (event) => {
    if (privateChats.size === 0 || closing || leaving || shuttingDown) return;
    event.preventDefault();
    win.hide();
    void privateChats.end(pair.client).finally(() => { if (!win.isDestroyed()) { closing = true; win.close(); } });
  });
  win.on("closed", () => {
    runtime.closeWindow(id);
    menuDestinations.delete(id);
    shellStates.delete(id);
    if (mainWindow === win) mainWindow = undefined;
    syncActivation();
    floatWithoutWindow();
  });
  win.on("hide", syncActivation);
  // The pill steps aside while this window is in front, and comes back when it isn't.
  for (const ev of ["focus", "blur", "show", "hide", "minimize", "restore", "closed"] as const) win.on(ev as "focus", followFront);
  // Windows ends the session (logoff, shutdown): let the app go without asking.
  // Windows: with unsaved work in a panel the shutdown is delayed (`query-session-end`, Electron's own door for an app that would lose data),
  // the question shows, and Windows lists MOSS as the app preventing it; Keep open leaves that to the person's choice there. Without
  // unsaved work nothing is delayed. (Electron takes no reason text for that list.)
  win.on("query-session-end", (event) => {
    if (heldPanels().length === 0) return;
    event.preventDefault();
    void unsavedAllowed("session").then((go) => { if (go) { shuttingDown = true; app.quit(); } });
  });
  win.on("focus", () => { appWindowFocused(MAIN_WINDOW); runtime.focusReturned(id); });
  win.webContents.on("before-input-event", (event, input) => shortcut(event, input, win));
  win.once("ready-to-show", () => showMainWindow(win));
  win.once("ready-to-show", () => startClock.at("window ready to show"));
  // The preview says what it is: its title stays as set (the page's own title never replaces it), and one small plain line sits at the
  // window's bottom right, on top of the page and deaf to the mouse, so it can never be taken for the installed app.
  if (typeof __MOSS_PREVIEW_BUILD__ === "string" && previewBanner !== undefined) {
    win.on("page-title-updated", (event) => event.preventDefault());
    const line = previewBanner;
    win.webContents.on("did-finish-load", () => {
      void win.webContents.executeJavaScript(`(() => { if (document.getElementById("moss-preview-line")) return; const e = document.createElement("div"); e.id = "moss-preview-line"; e.textContent = ${JSON.stringify(line)}; const s = e.style; s.position = "fixed"; s.right = "10px"; s.bottom = "6px"; s.zIndex = "2147483647"; s.font = "11px -apple-system, system-ui, sans-serif"; s.color = "rgba(128,128,128,0.95)"; s.pointerEvents = "none"; s.userSelect = "none"; document.body.appendChild(e); })()`).catch(() => undefined);
    });
  }
  // The dev copy keeps its title (no line drawn in the window: the owner, 2026-12-20, "remove this bottom strip").
  if (devCopy?.mark !== undefined) {
    win.on("page-title-updated", (event) => event.preventDefault());
  }
  await win.loadURL("moss-core://app/");
  return win;
}

// ------------------------------------------------------------------------------------------------
// Session windows (session-windows.ts): a session in a window of its own, the same shell given that one session (`app.root`'s
// `session` prop), our own windows on every system. One place at a time: the shells hear which sessions are in windows of their
// own (`session-windows`), the main window's drops their tabs, and going to one brings its window forward.
// ------------------------------------------------------------------------------------------------

const sessionWindows = new SessionWindowBook<BrowserWindow>();
/** The presence name of the app window that had the focus last (`focusedWindowOf`). */
let lastFocusedWindow: string | undefined;
/** The kept list is written a beat after the last move (a drag moves a window many times). */
let keepTimer: ReturnType<typeof setTimeout> | undefined;

const liveWin = (w: BrowserWindow | undefined): w is BrowserWindow => w !== undefined && !w.isDestroyed();

/** The app's windows that show a shell: the main window and each session window. */
function appWindows(): BrowserWindow[] {
  return [...(liveWin(mainWindow) ? [mainWindow] : []), ...sessionWindows.entries().map((e) => e.win).filter((w) => !w.isDestroyed())];
}

/** A window's presence name: the main window's, a session window's (`session.<n>`), or none for any other window. */
function windowNameOf(windowId: number | undefined): string | undefined {
  if (windowId === undefined) return undefined;
  if (liveWin(mainWindow) && mainWindow.id === windowId) return MAIN_WINDOW;
  for (const e of sessionWindows.entries()) if (!e.win.isDestroyed() && e.win.id === windowId) return e.name;
  return undefined;
}

/** The app window in front now, or the one that was last (a card window docks over it). */
function frontAppWindow(): BrowserWindow | undefined {
  const name = focusedWindowOf([...(liveWin(mainWindow) ? [{ name: MAIN_WINDOW, focused: mainWindow.isFocused() }] : []), ...sessionWindows.entries().filter((e) => !e.win.isDestroyed()).map((e) => ({ name: e.name, focused: e.win.isFocused() }))], lastFocusedWindow);
  if (name === MAIN_WINDOW) return liveWin(mainWindow) ? mainWindow : sessionWindows.entries().find((e) => !e.win.isDestroyed())?.win;
  return sessionWindows.entries().find((e) => e.name === name && !e.win.isDestroyed())?.win;
}

/** A window of the app got the focus: when the window in front changed (a click from one of ours to another), the router hears it at once. */
function appWindowFocused(name: string): void {
  if (lastFocusedWindow === name) return;
  lastFocusedWindow = name;
  void reportPresence();
}

/** Each shell hears which sessions are in windows of their own now. */
function tellSessionWindows(only?: number): void {
  const sessions = sessionWindows.sessions();
  for (const w of appWindows()) if (only === undefined || w.id === only) runtime.rootPartMessage(w.id, { type: "session-windows", sessions });
}

/** Whether the engine has notices, as the window last read them: each shell leaves their bell room in its first row. */
let noticesAny = false;
/** One of them hasn't been seen: the bell's dot. */
let noticesUnseen = false;
function tellNotices(only?: number): void {
  for (const w of appWindows()) if (only === undefined || w.id === only) {
    // While a card waits, or something dims the window, the app's own bell is away: MOSS's own shell draws it, at the same place.
    const name = windowNameOf(w.id), placed = sealed.pendingIds().map((id) => ({ id, card: sealed.get(id), place: enginePlaces.get(id) }));
    const ownIds = program !== "code" ? [] : ownCardsOf(name, placed);
    const own = (sealed.anyPending() || dimmedWindows.has(w.id)) && runtime.shellFrames(w.id).length > 0;
    runtime.rootPartMessage(w.id, { type: "notices", any: noticesAny, ...(noticesUnseen ? { unseen: true as const } : {}), ...(own ? { waiting: [...ownCardRows(), ...waiting.rows()] } : {}), ...(ownIds.length > 0 ? { own: ownIds } : {}), ...(program === "code" ? { placed: ownCardsIn(name, placed) } : {}) });
  }
}

/** The kept list, written a beat after the last change; never while the app is leaving (its windows close then, and open again next time). */
function keepSessionWindows(now = false): void {
  if (leaving || shuttingDown) return;
  clearTimeout(keepTimer);
  const write = () => {
    prefs = { ...prefs, sessionWindows: sessionWindows.kept() };
    writePrefs(prefsFile(), prefs, log);
  };
  if (now) { write(); return; }
  keepTimer = setTimeout(write, 500);
  keepTimer.unref?.();
}

function workAreaAt(point: { x: number; y: number } | undefined): Rect {
  const d = point !== undefined ? screen.getDisplayNearestPoint(point) : liveWin(mainWindow) ? screen.getDisplayMatching(mainWindow.getBounds()) : screen.getPrimaryDisplay();
  return d.workArea;
}

/** Opens a session in a window of its own (or brings its window forward when it has one): at `bounds` when given (a restart's
 *  kept place, a drop's point), else a step from the main window. `focus`: the person asked (a drop, a shift-click, a menu): it
 *  comes forward; a restart's windows open without taking the focus. */
async function openSessionWindow(session: string, bounds: Rect | undefined, focus: boolean): Promise<BrowserWindow | undefined> {
  if (!mountNow.mainWindow) return undefined;
  const had = sessionWindows.windowOf(session);
  if (liveWin(had)) {
    if (focus) bringSessionWindow(had);
    return had;
  }
  if (sessionWindows.size >= MAX_SESSION_WINDOWS) { log(`window: a session window was not opened (${MAX_SESSION_WINDOWS} are open)`); return undefined; }
  openInLastLook();
  const dark = nativeTheme.shouldUseDarkColors;
  const plan = mainWindowPlan({
    platform: process.platform,
    acrylic: process.platform === "win32" && windowsHasAcrylic(osRelease()),
    title: sessionWindowTitle(undefined, identity.productName),
    dark,
    ...windowColours(dark),
    wayland: session_ === "wayland",
    textFactor: textFactor(),
    webPreferences: webPreferences({ preload: join(here, "preload.cjs"), partition: UI_PARTITION, headless: headless && invisible === undefined, offscreen: args.capture !== undefined }),
  });
  const at = bounds ?? newWindowBounds({ ...(liveWin(mainWindow) ? { main: mainWindow.getBounds() } : {}), workArea: workAreaAt(undefined) });
  const least = leastSize(SESSION_WINDOW_MIN, textFactor());
  const win = new BrowserWindow({ ...plan.options, x: at.x, y: at.y, width: at.width, height: at.height, minWidth: least.width, minHeight: least.height });
  const name = sessionWindows.add(session, win, at);
  const id = win.id;
  followTextSize(win);
  watchWindow(win);
  runtime.openWindow(id, { material: plan.material, session });
  windowAtTextSize(win);
  win.on("resize", () => runtime.setWindowWidth(id, win.getContentBounds().width / textFactorOf(id)));
  // Its place is kept as it changes (a restart opens it there again).
  for (const ev of ["moved", "resized", "move", "resize"] as const) win.on(ev as "moved", () => { if (!win.isDestroyed()) { sessionWindows.moved(session, smallWindows.get(id)?.placeOf() ?? win.getNormalBounds()); keepSessionWindows(); } });
  win.on("closed", () => {
    runtime.closeWindow(id);
    shellStates.delete(id);
    shellTabCounts.delete(id);
    dimmedWindows.delete(id);
    cardDims.delete(id);
    if (lastFocusedWindow === name) lastFocusedWindow = undefined;
    // At quit every window closes: the list stays as it was, and these windows open again at the next start.
    if (sessionWindows.windowOf(session) === win) {
      sessionWindows.remove(session);
      if (!leaving && !shuttingDown) { keepSessionWindows(true); tellSessionWindows(); }
    }
    syncActivation();
    floatWithoutWindow();
    void reportPresence();
  });
  win.on("hide", syncActivation);
  for (const ev of ["focus", "blur", "show", "hide", "minimize", "restore", "closed"] as const) win.on(ev as "focus", followFront);
  win.on("focus", () => { appWindowFocused(name); runtime.focusReturned(id); });
  win.webContents.on("before-input-event", (event, input) => shortcut(event, input, win));
  // The title is the window's own (the session's name, from its shell's `title` ask), never the page's.
  win.on("page-title-updated", (event) => event.preventDefault());
  win.once("ready-to-show", () => {
    if (headless) return;
    if (focus) showMainWindow(win);
    else { if (process.platform === "darwin") app.setActivationPolicy("regular"); win.showInactive(); syncActivation(); }
  });
  log(`window: session window ${name} opened${focus ? "" : " (kept from the last run)"}`);
  keepSessionWindows(true);
  // The main window lets go of the session's tab; the new window's own shell hears it as it reports.
  tellSessionWindows();
  void reportPresence();
  await win.loadURL("moss-core://app/");
  return win;
}

/** A session window comes forward (its row in the list, a card's open, a notification): restored, shown and focused. */
function bringSessionWindow(win: BrowserWindow): void {
  if (headless) return;
  if (win.isMinimized()) win.restore();
  showMainWindow(win);
  win.focus();
}

/** The session leaves its own window and comes back as a tab of the main window, shown there. */
async function moveSessionBack(session: string): Promise<void> {
  const win = sessionWindows.windowOf(session);
  sessionWindows.remove(session);
  keepSessionWindows(true);
  tellSessionWindows();
  if (liveWin(win)) win.close();
  log("window: a session window moved back to the main window");
  const main = await openMainWindow();
  if (main !== undefined) runtime.rootPartMessage(main.id, { type: "shell-act", act: { kind: "go", target: { session } } });
}

/** The main window comes forward, at a session or at the start page. */
async function mainWindowAt(session: string | undefined): Promise<void> {
  if (session !== undefined && sessionWindows.has(session)) {
    const w = sessionWindows.windowOf(session);
    if (liveWin(w)) { bringSessionWindow(w); return; }
  }
  const main = await openMainWindow();
  if (main !== undefined) runtime.rootPartMessage(main.id, { type: "shell-act", act: { kind: "go", target: session !== undefined ? { session } : { page: "start" } } });
}

/** An ask from a window's shell (only its `app.root` part reaches here: ui/electron.ts checks it). */
function sessionWindowAsk(windowId: number, raw: unknown): void {
  const ask = cleanAsk(raw);
  if (ask === undefined) return;
  const from = BrowserWindow.fromId(windowId);
  if (from === null || from.isDestroyed()) return;
  const isMain = liveWin(mainWindow) && mainWindow.id === windowId;
  const own = sessionWindows.sessionOf(from);
  // The panel's sign (float/): only while this system keeps a window above the others; again on what floats, it ends.
  if (ask.op === "float") { if (floats.can && (own === undefined || own === ask.session)) floating().open({ session: ask.session, of: ask.of }); return; }
  if (ask.op === "unfloat") { floatNow?.close(); return; }
  if (ask.op === "enlarge") { smallWindows.get(windowId)?.enlarge(); return; }
  if (ask.op === "title") {
    if (own !== undefined) from.setTitle(sessionWindowTitle(ask.title, identity.productName));
    return;
  }
  if (ask.op === "main") { void mainWindowAt(ask.session); return; }
  if (ask.op === "focus") {
    const w = sessionWindows.windowOf(ask.session);
    if (liveWin(w)) bringSessionWindow(w);
    else void mainWindowAt(ask.session);
    return;
  }
  if (ask.op === "back") {
    if (sessionWindows.has(ask.session)) void moveSessionBack(ask.session);
    return;
  }
  if (ask.op === "open") {
    if (!isMain && own !== ask.session) return;
    if (own === ask.session) { bringSessionWindow(from); return; }
    void openSessionWindow(ask.session, undefined, true);
    return;
  }
  // A dragged tab let go: where the pointer is now decides (none on Wayland, where no window learns the pointer outside its own).
  const point = session_ === "wayland" ? undefined : screen.getCursorScreenPoint();
  const decision = dropDecision({ from: isMain ? "main" : "session", point, source: from.getBounds(), ...(liveWin(mainWindow) && mainWindow.isVisible() && !mainWindow.isMinimized() ? { main: mainWindow.getBounds() } : {}), barHeight: TITLE_BAR_HEIGHT * textFactor(), ...(ask.outside === true ? { outside: true } : {}) });
  log(`window: a tab's drop ${decision === "open" ? "opens its session in a window of its own" : decision === "back" ? "moves its session back to the main window" : "changes nothing"}`);
  if (decision === "open" && isMain) {
    const area = workAreaAt(point);
    void openSessionWindow(ask.session, newWindowBounds({ ...(point !== undefined ? { point } : { main: from.getBounds() }), workArea: area }), true);
  } else if (decision === "back" && own === ask.session) void moveSessionBack(ask.session);
}

/** At a start, once the engine answers: the session windows kept from the last run open again, each once, where they were (on a
 *  display that is still there), for each session the engine still has. A list that could not be read is tried again on the next
 *  connection; a session that is gone is dropped from the list. */
let sessionWindowsRestored = false;
async function restoreSessionWindows(client: { request<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T> }): Promise<void> {
  if (sessionWindowsRestored || !mountNow.mainWindow || program !== "code") return;
  const kept = prefs.sessionWindows ?? [];
  if (kept.length === 0) { sessionWindowsRestored = true; return; }
  let ids: Set<string> | undefined;
  try {
    const r = await client.request<{ sessions: SessionView[] }>("session.list", {}, 10_000);
    ids = listedSessions(r);
  } catch {
    ids = undefined;
  }
  if (pair.client !== client || leaving || shuttingDown) return;
  const plan = restorePlan(kept, ids, screen.getAllDisplays().map((d) => d.workArea));
  if (ids === undefined) { log("window: the kept session windows wait (the session list could not be read)"); return; }
  sessionWindowsRestored = true;
  if (plan.open.length !== kept.length) log(`window: ${kept.length - plan.open.length} kept session window(s) not opened again (their sessions are gone)`);
  prefs = { ...prefs, sessionWindows: plan.keep };
  writePrefs(prefsFile(), prefs, log);
  for (const k of plan.open) await openSessionWindow(k.session, k.bounds, false).catch((err: unknown) => log(`window: a kept session window did not open: ${why(err)}`));
}

// ------------------------------------------------------------------------------------------------
// Surface windows (`app.surface` entries with a `window`: the island, the pill). Each has its own core root, which
// mounts its one entry from its plugin's layer. They start hidden; the surface shows itself, sizes itself and says
// where it takes clicks (elsewhere clicks pass through to whatever is under it). Never shown in a headless run.
// ------------------------------------------------------------------------------------------------

interface Surface {
  win: BrowserWindow;
  /** The entry's id (`island`); the ref (`<plugin>#<id>`) is the surface's own key. */
  id: string;
  ref: string;
  pluginId: string;
  placement?: string;
  regions: Rect[];
  clicks: ClickThrough;
  poll?: ReturnType<typeof setInterval>;
  /** What the part last asked for (`visible`); the window shows only while `surfaceShown` agrees (a surface that says `front: "steps-aside"` leaves for the main window). */
  wantsVisible?: boolean;
  /** What its manifest and its plugin's capabilities say (`SurfaceEntry`): it floats (`overlay`), draws the pending cards while the
   *  window isn't in front (`window.cards`), steps aside for the window in front, and is summoned by the four-finger tap. */
  floats: boolean;
  cards: boolean;
  stepsAside: boolean;
  tap: boolean;
  /** `window.moves`: the person moves it (surface-places.ts). It stands where they left it on each display, at the
   *  size they gave it there, and stays off another app's full screen and out of pictures of the screen unless its part asks. */
  moves: boolean;
  /** It stands on the display's lower edge, and the person slides it along that. */
  stands: boolean;
  withApps: boolean;
  /** What its part asked for before `zoom`. */
  size: { width: number; height: number };
  mask?: Mask;
  overFullScreen: boolean;
  /** It asked to be in pictures of the screen. */
  inPictures: boolean;
  /** Another app fills its display now. */
  filled: boolean;
  look?: ReturnType<typeof setInterval>;
}

/** A test-marked headless build's stand-in for the window being in front (its windows are never the focused ones): the file named
 *  by MOSS_TEST_MAIN_FRONT_FILE holds `front` or `back`, read every 100 ms. Compiled out of a release (the marker gate's TEST_ONLY_APP_STRINGS checks it). */
let frontSeam: boolean | undefined;
/** lane HS: a test-marked headless build's press into the panel's viewport (the run's DevTools can't reach that view: the
 *  browser's contents are closed to debugging): the file named by MOSS_TEST_VIEWPORT_PRESS_FILE holds `x,y` (or `x,y,letters`, typed after the press), read every
 *  100 ms, pressed once and removed. Compiled out of a release (TEST_ONLY_APP_STRINGS). */
let viewportPressSeam = false;
function startViewportPressSeam(): void {
  if ((typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string") && headless && process.env.MOSS_TEST_VIEWPORT_PRESS_FILE) {
    const file = process.env.MOSS_TEST_VIEWPORT_PRESS_FILE;
    viewportPressSeam = true;
    setInterval(() => {
      let word = "";
      try { word = readFileSync(file, "utf8").trim(); rmSync(file, { force: true }); } catch { return; }
      const [, ax, ay, typed] = /^([\d.]+),([\d.]+)(?:,(\w{1,40}))?$/.exec(word) ?? [];
      const x = Number(ax), y = Number(ay);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      log(`browser: the test seam pressed the panel at ${x},${y} (${remoteViewsNow?.testPress(x, y, typed) ?? 0} view(s))`);
    }, 100).unref?.();
  }
}

function startFrontSeam(): void {
  // The marks first and the whole seam inside them (as MOSS_TEST_APPEARANCE_FILE's is): a release folds the test to
  // false and drops the block, the variable's name with it. An early return on `!headless || …` left the name in.
  if ((typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string") && headless && process.env.MOSS_TEST_MAIN_FRONT_FILE) {
    const file = process.env.MOSS_TEST_MAIN_FRONT_FILE;
    const read = () => {
      let word = "";
      try { word = readFileSync(file, "utf8").trim(); } catch { return; }
      const next = word === "front" ? true : word === "back" ? false : undefined;
      if (next === undefined || next === frontSeam) return;
      frontSeam = next;
      log(`window: the test seam says the main window is ${next ? "in front" : "not in front"}`);
      followFront();
    };
    setInterval(read, 100).unref?.();
  }
}

/** A test-marked build's stand-in for the user closing and reopening the main window (the background part's row): the file named
 *  by MOSS_TEST_WINDOW_FILE holds `close <n>`, `open <n>`, `move <x> <y>` or `state <n>`, read every 100 ms; a new line closes the main window,
 *  opens it again (as the tray's Open does), puts it at a place, or says in the log how Electron has it. Compiled out of a release (the
 *  marker gate's TEST_ONLY_APP_STRINGS checks it). */
function startWindowSeam(): void {
  if ((typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string") && headless && process.env.MOSS_TEST_WINDOW_FILE) {
    const file = process.env.MOSS_TEST_WINDOW_FILE;
    let last = "";
    setInterval(() => {
      let word = "";
      try { word = readFileSync(file, "utf8").trim(); } catch { return; }
      if (word === last) return;
      last = word;
      if (word.startsWith("close")) {
        if (mainWindow !== undefined && !mainWindow.isDestroyed()) { log("window: the test seam closes the main window"); mainWindow.close(); }
      } else if (word.startsWith("open")) {
        log("window: the test seam opens the main window");
        void openMainWindow();
      } else if (word.startsWith("move")) {
        // `move <x> <y>`: the window put at a place (a drag row's start: a press sent through DevTools carries no screen point of its own,
        // so the drag reads it in the window's own coordinates, right only with the window at the screen's origin).
        const m = /^move (-?\d+) (-?\d+)(?: \d+)?$/.exec(word);
        if (m !== null && mainWindow !== undefined && !mainWindow.isDestroyed()) { mainWindow.setPosition(Number(m[1]), Number(m[2])); log(`window: the test seam moves the main window to (${m[1]}, ${m[2]})`); }
      } else if (word.startsWith("state")) {
        // `state <n>`: the main window as Electron has it, in one line, read only (a press row whose page never reads itself visible
        // prints it). Painting and the frame rate are an offscreen window's own; a window drawn on the screen says n/a for both.
        const w = mainWindow;
        const yes = (v: boolean): string => (v ? "yes" : "no");
        if (w === undefined || w.isDestroyed()) log("window: the test seam reads the main window: none");
        else {
          const b = w.getBounds();
          const d = screen.getDisplayMatching(b);
          const off = w.webContents.isOffscreen();
          log(`window: the test seam reads the main window: shown ${yes(w.isVisible())}, minimized ${yes(w.isMinimized())}, focused ${yes(w.isFocused())}, offscreen ${yes(off)}, painting ${off ? yes(w.webContents.isPainting()) : "n/a"}, frame rate ${off ? w.webContents.getFrameRate() : "n/a"}, throttled ${yes(w.webContents.getBackgroundThrottling())}, bounds ${b.x},${b.y} ${b.width}x${b.height}, display ${d.bounds.width}x${d.bounds.height} at ${d.bounds.x},${d.bounds.y} scale ${Math.round(d.scaleFactor * 100) / 100}`);
        }
      }
    }, 100).unref?.();
  }
}

function mainState(): MainWindowState {
  // The preview has no island and no host: no other place draws a card, so its one window counts as in front whenever it exists, and the router keeps every card in it.
  if (typeof __MOSS_PREVIEW_BUILD__ === "string") return previewMainState(mainWindow);
  if (frontSeam !== undefined) return { exists: true, visible: true, minimized: false, focused: frontSeam };
  // MOSS is in front while its main window or one of its own card windows has the focus (a click on a card blurs the main window).
  return mossFront(mainWindow, [...fallbacks.values()].map((f) => f.win), sessionWindows.entries().map((e) => e.win));
}

/** This program's presence to the engine's router (lane RT, §3.5; `PresenceReporter`): its main window, focused or not (the
 *  front watcher's settled state), visible, and which session or bot it shows. Sent on every change and at least every
 *  `PRESENCE_REFRESH_MS`; an engine that doesn't serve it yet is asked again on the next connection. */
let lastSaid = "";
let presenceClient: DaemonClient | undefined;
const reportDeviceZone = deviceZoneReporter();
const presence = new PresenceReporter({
  read: () => {
    const st = mainState();
    // The main window's own entry: it may be closed while a session window is open (the app is still in front then).
    const own = typeof __MOSS_PREVIEW_BUILD__ === "string" || frontSeam !== undefined || sessionWindows.size === 0 ? st
      : liveWin(mainWindow) ? { exists: true, visible: mainWindow.isVisible(), minimized: mainWindow.isMinimized() } : { exists: false, visible: false, minimized: false };
    return { exists: own.exists, visible: own.visible, minimized: own.minimized, front: mainWindowFront(st) };
  },
  showing: () => (mainWindow !== undefined && !mainWindow.isDestroyed() ? showingOf(shellStates.get(mainWindow.id)) : null),
  // Each session window, showing its one session (a Settings dialog over it shows none, as the main window's does).
  others: () => sessionWindows.entries().filter((e) => !e.win.isDestroyed()).map((e) => ({ window: e.name, visible: e.win.isVisible(), minimized: e.win.isMinimized(), showing: shellStates.get(e.win.id)?.dialog === "settings" ? null : { kind: "session" as const, id: e.session } })),
  focusedWindow: () => (frontSeam !== undefined ? MAIN_WINDOW : windowNameOf(frontAppWindow()?.id) ?? MAIN_WINDOW),
  send: async (report) => {
    // lane HS: the host has no windows: only windows report presence (§3.5).
    if (program === "host") return "unserved";
    const client = pair?.client;
    if (client === undefined) return "failed";
    if (client !== presenceClient) { presenceClient = client; presence.reconnected(); }
    try {
      await client.request("presence.report", report, 5_000);
      return "sent";
    } catch (err) {
      return err instanceof RpcCallError && err.code === -32601 ? "unserved" : "failed";
    }
  },
  // Said once per change (ids and kinds only).
  log: (line) => { if (line !== lastSaid) { lastSaid = line; log(line); } },
});
if (typeof __MOSS_PREVIEW_BUILD__ === "string") presence.settled(true);
function reportPresence(): Promise<void> {
  return presence.report();
}
/** Before a press is judged: the placement it reads is the one the press was made in. */
function presenceIfStale(): Promise<void> {
  return presence.beforePress();
}
if (process.type === "browser") setInterval(() => void reportPresence(), PRESENCE_REFRESH_MS).unref?.();

/** The choices this computer keeps across restarts (the surfaces put away). */
const prefsFile = (): string => join(app.getPath("userData"), "prefs.json");
/** What the windows had open and the words not sent (kept-windows.ts): read as the first window asks, written once more as the app goes. */
let keptNow: KeptWindows | undefined;
// app.exit does not wait for a renderer's pagehide. Ask each shell for the end of its pending batch before the engine or window goes.
// The shell's own synchronous read follows its writes on the same connection. A window that has already gone can't hold up Quit.
const keptReads = new Map<number, () => void>();
async function keepBeforeQuit(): Promise<void> {
  if (!keptNow) return;
  await Promise.all(appWindows().map(({ id }) => new Promise<void>((done) => {
    keptReads.get(id)?.();
    const finish = () => { clearTimeout(limit); keptReads.delete(id); done(); };
    const limit = setTimeout(finish, 500);
    keptReads.set(id, finish);
    try { runtime.rootPartMessage(id, { type: "command", name: "keep-before-quit" }); } catch { finish(); }
  })));
}
const keptWindows = (): KeptWindows => (keptNow ??= new KeptWindows({ file: join(app.getPath("userData"), "windows.json"), now: () => Date.now(), log }));
const keptNameOf = (windowId: number): string => runtime.sessionOfWindow(windowId) ?? MAIN;
app.on?.("will-quit", () => keptNow?.flush());
let prefs: AppPrefs = process.type === "browser" ? readPrefs(prefsFile()) : { ...DEFAULT_PREFS };
let trayState: TrayState | undefined;

/** What the user has done to each surface (by its ref): only "hidden" is kept across restarts (a summon is for this run). */
const surfaceModes = new Map<string, PutAway>();
const modeOf = (s: Surface): PutAway => surfaceModes.get(s.ref) ?? (prefs.hiddenSurfaces.includes(s.ref) ? "hidden" : "auto");
/** The tray lines plugins added that toggle a surface (`app.tray` with `toggles`), by the surface's ref. */
const trayToggleOf = (ref: string) => runtime.trayEntries().find((t) => t.surface === ref);

/** Who uses an app or the screen of this computer now, for the menu bar item, its panel and its menu. */
let atWorkRows: AtWork[] = [];
let atWorkHeard = false;
function workNow(list: AtWork[]): void {
  if (list.length === 0 && atWorkRows.length === 0) return;
  atWorkRows = list;
  if (codePanel !== undefined) codePanel.atWork = list;
  refreshTray();
}
/** The list now; an event that came first is newer. An engine that is older has none. */
async function readAtWork(client: DaemonClient): Promise<void> {
  if (tray === undefined) return;
  atWorkHeard = false;
  await client.request("events.subscribe", { areas: ["computers"] }, 5_000).catch(() => undefined);
  const r = COMPUTERS_METHODS.computersAtWork.result.safeParse(await client.request("computers.atWork", {}, 5_000).catch(() => undefined));
  if (r.success && !atWorkHeard && pair.client === client) workNow(r.data.list);
}
/** The person's Stop: the ordinary one, which the engine takes to where the turn runs. When it can't, the list says so. */
function stopWork(id: string): void {
  void pair?.client?.request("session.interrupt", { id }, 15_000).catch((err: unknown) => log(`tray: a stop wasn't done (${why(err)})`));
}

/** The plugins' lines in the tray's menu, as the surfaces' states say. A surface that keeps stopping (`gaveUp`) and has no line gets one while it is away:
 *  its Show is the person's way to have it back. */
function trayLines(): TrayLine[] {
  const lines = linesHere(runtime.trayEntries(), surfaces).map((t) => {
    // A command's line says whose it is (a plugin's own words are not the menu's); a toggle's verb is MOSS's.
    if (t.surface === undefined) return { ref: t.ref, title: `${t.title} (${t.pluginName})` };
    const s = [...surfaces.values()].find((x) => x.ref === t.surface);
    return { ref: t.ref, title: t.title, hidden: s !== undefined && (modeOf(s) === "hidden" || gaveUp.has(s.ref)) };
  });
  const away = runtime.surfaceEntries().filter((e) => gaveUp.has(e.ref) && surfaces.has(e.ref) && trayToggleOf(e.ref) === undefined);
  return [...lines, ...away.map((e) => ({ ref: e.ref, title: e.title, hidden: true }))];
}
/** The tray's menu as it is now. */
function refreshTray(): void {
  if (trayState === undefined) return;
  const lines = trayLines();
  const tapTitles = [...surfaces.values()].filter((s) => s.tap).map((s) => trayToggleOf(s.ref)?.title ?? s.id);
  trayState = { ...trayState, lines, tapTitles, atWork: atWorkRows, ...(touches !== null && touches !== undefined ? { fourFingerTap: prefs.fourFingerTap } : {}) };
  tray?.show(trayState);
}

/** A tray line pressed: a toggle puts its surface away or gives it back; a command runs through the core, and only a command the
 *  core lists as this plugin's own (a line can't run another plugin's). */
function runTrayLine(ref: string): void {
  const line = runtime.trayEntries().find((t) => t.ref === ref);
  if (line === undefined) { const s = surfaces.get(ref); if (s !== undefined) askedFor(s); return; }
  if (line.surface !== undefined) {
    const s = [...surfaces.values()].find((x) => x.ref === line.surface);
    if (s !== undefined && askedFor(s) === undefined) setSurfaceMode(s, afterTray(modeOf(s)), "from the tray");
    return;
  }
  if (line.command === undefined) return;
  const client = pair.client;
  if (client === undefined) return;
  void client.request<{ commands?: { name?: string; pluginId?: string }[] }>("command.list", {}, 10_000)
    .then((r) => {
      const mine = (r.commands ?? []).some((c) => c.name === line.command && c.pluginId === line.pluginId);
      if (!mine) { log(`tray: ${ref} names a command ${line.pluginId} doesn't have`); return undefined; }
      return client.request("command.run", { name: line.command }, 30_000);
    })
    .catch((err: unknown) => log(`tray: ${ref}'s command didn't run (${why(err)})`));
}

/** Whether a surface's part has asked to be shown (it asks until it has nothing to show). */
const surfaceWants = (s: Surface): boolean => s.wantsVisible === true;

/** Puts a surface away, summons it (a tap shows it over MOSS's own window too, until the next tap) or gives it its usual
 *  behaviour back. The window follows at once, the tray line says what a press will do next, and the log says what happened on
 *  the screen. */
function setSurfaceMode(s: Surface, mode: PutAway, how: string): void {
  if (modeOf(s) === mode && surfaceModes.has(s.ref)) return;
  surfaceModes.set(s.ref, mode);
  const hidden = mode === "hidden";
  if (prefs.hiddenSurfaces.includes(s.ref) !== hidden || prefs.pillHidden) {
    prefs = { ...prefs, pillHidden: false, hiddenSurfaces: hidden ? [...prefs.hiddenSurfaces, s.ref] : prefs.hiddenSurfaces.filter((r) => r !== s.ref) };
    writePrefs(prefsFile(), prefs, log);
  }
  applyVisibility(s);
  refreshTray();
  const front = mainWindowFront(mainState());
  log(`surface: ${s.id} ${mode === "hidden" ? "put away" : mode === "summoned" ? (front ? "summoned over the main window" : "summoned") : front && s.stepsAside ? "back to its usual place (not shown: the main window is in front)" : "shown"} ${how}`);
}

/** The first version's `pillHidden` switch, applied once to the surfaces that have a tray toggle (the pill's, today), then cleared. */
function applyLegacyHidden(s: Surface): void {
  if (!prefs.pillHidden || trayToggleOf(s.ref) === undefined) return;
  prefs = withLegacyHidden(prefs, s.ref);
  writePrefs(prefsFile(), prefs, log);
}

/** The four-finger tap (macOS, where the touch add-on is built): on unless turned off in the tray, never in a headless or
 *  test run (nothing there reads the trackpad). A tap does what the tray's Hide / Show line does, to every surface whose
 *  manifest says `summon: ["tap"]`. */
let touches: TouchAddon | undefined | null = null;
let fourFingerTap: FourFingerTap | undefined;
function syncFourFingerTap(): void {
  try {
    syncFourFingerTapUnguarded();
  } catch (err) {
    log(`touches: four-finger tap off (${err instanceof Error ? err.message : String(err)})`);
  }
}
function syncFourFingerTapUnguarded(): void {
  if (headless || preview || typeof __MOSS_TEST_BUILD__ === "string" || process.platform !== "darwin") return;
  // (The dev copy's tap is for its own pill: beside the installed MOSS's, the tap is that one's.)
  if (devCopy !== undefined && installedUp) return void fourFingerTap?.stop();
  if (touches === null) touches = loadTouches(join(here, "native", "touches.node"), log);
  if (touches === undefined) return;
  if (fourFingerTap === undefined) {
    fourFingerTap = new FourFingerTap(touches, () => {
      // What it did, for the log: which surface went or came is that surface's own line.
      let done = 0;
      for (const s of [...surfaces.values()]) if (s.tap) { done++; if (askedFor(s) === undefined) setSurfaceMode(s, afterTap(modeOf(s), frontRule(s), surfaceWants(s), mainState()), "by the four-finger tap"); }
      return done > 0 ? `${done} surface(s) put away or shown` : "nothing here answers it";
    }, log);
    powerMonitor.on("resume", () => fourFingerTap?.reattach());
    powerMonitor.on("unlock-screen", () => fourFingerTap?.reattach());
  }
  if (prefs.fourFingerTap) fourFingerTap.start();
  else fourFingerTap.stop();
  if (trayState !== undefined) trayState = { ...trayState, fourFingerTap: prefs.fourFingerTap };
}

function setFourFingerTap(on: boolean): void {
  if (prefs.fourFingerTap === on) return;
  prefs = { ...prefs, fourFingerTap: on };
  writePrefs(prefsFile(), prefs, log);
  syncFourFingerTap();
  refreshTray();
  log(`touches: four-finger tap turned ${on ? "on" : "off"}`);
}

// lane HS (row 53's cause): the island's fold hands key back to the window it took it from at the press (focus-handback.ts).
const focusBack = new FocusHandBack();
const isSurfaceWindow = (id: number): boolean => [...surfaces.values()].some((x) => !x.win.isDestroyed() && x.win.id === id);
app.on("browser-window-focus", (_e, w) => focusBack.focused(w.id, isSurfaceWindow(w.id)));
app.on("browser-window-blur", (_e, w) => focusBack.blurred(w.id, isSurfaceWindow(w.id)));
app.on("browser-window-created", (_e, w) => { const id = w.id; w.once("closed", () => focusBack.closed(id)); });
// Windows ends the session (a logoff, a restart): any window hears it, the main one may be closed. Nothing is asked from here on.
app.on("browser-window-created", (_e, w) => { w.on("session-end", () => { shuttingDown = true; }); });
/** Hides a surface's window; one that is key and took key from a window of this program at a press gives it back to that
 *  window (a press never focuses anything by itself, and nothing the person did not have in front is raised). */
function hideSurface(s: Surface): void {
  const back = focusBack.hiding(s.win.id, s.win.isFocused());
  s.win.hide();
  if (back === undefined) return;
  const w = BrowserWindow.fromId(back);
  if (w === null || w.isDestroyed() || !w.isVisible()) return;
  w.focus();
  log(`focus: ${s.ref} folded while key: key back to the window it took it from`);
}

function frontRule(s: Surface) {
  return { waits: (s.withApps && program === "host" && !appsRun) || (s.moves && s.filled && !s.overFullScreen), stepsAside: s.stepsAside, holdsPlacedCard: s.cards && islandHoldsCard(), hostFront: program === "host" ? engineFront : undefined };
}

function applyVisibility(s: Surface): void {
  if (s.win.isDestroyed()) return;
  if (gaveUp.has(s.ref)) { if (s.win.isVisible()) hideSurface(s); return; }
  // lane HS (R12): a plugin's overlay stands down while a card is pending here, so nothing it draws is over a sealed button
  // (decided, and said, whether or not the part has asked to show yet).
  const down = overlayStandsDown(s, sealed.anyPending(), drawerExempt(s, sealed.pendingHeldIn(s.win.id), (id) => enginePlaces.get(id)?.kind === "island", (id) => runtime?.cardSurfaceMayDraw?.(id) !== false));
  if (down !== stoodDown.has(s.ref)) {
    if (down) stoodDown.add(s.ref); else stoodDown.delete(s.ref);
    log(`surface: ${s.ref} ${down ? "hidden while a card is pending (a plugin's on-screen part)" : sealed.anyPending() ? "back (it draws the pending card)" : "back (no card pending here)"}`);
  }
  if (down && s.win.isVisible()) hideSurface(s);
  if (s.wantsVisible === undefined) return;
  // Before it shows, never after: nothing of it stands over an app that fills the display.
  if (s.moves && !s.win.isVisible()) s.filled = filledNow(s);
  const show = !down && surfaceShown(frontRule(s), s.wantsVisible, mainState(), modeOf(s));
  if (show && invisible !== undefined && !s.win.isVisible()) showInvisible(s.win);
  else if (show && (!headless || visibleSurface(visibleXvfb.on, s.id)) && !s.win.isVisible()) s.win.showInactive();
  else if (!show && s.win.isVisible()) hideSurface(s);
  if (s.moves) lookForFullScreen(s);
  clickThrough(s);
}

/** Whether MOSS or MOSS Code runs (`host.front`'s `apps`), for the surfaces that show only with them. A copy that starts again, as after an
 *  update, is back within the moment waited. (On Windows and Linux, where closing the last window ends MOSS, the engine counts it as running
 *  until the person's Quit: core `host/apps-run.ts`.) */
let appsRun = false;
let appsGoing: ReturnType<typeof setTimeout> | undefined;
function appsNow(running: boolean): void {
  clearTimeout(appsGoing);
  if (running === appsRun) return;
  const set = (): void => {
    appsRun = running;
    log(`host: ${running ? "MOSS or MOSS Code runs" : "neither MOSS nor MOSS Code runs"}`);
    for (const s of surfaces.values()) if (s.withApps) applyVisibility(s);
  };
  if (running) set();
  else { appsGoing = setTimeout(set, 3_000); appsGoing.unref?.(); }
}

/** Whether another app fills the display a surface stands on. macOS: read from the window list (places and sizes alone). Windows says it itself
 *  (the engine asks, `host.screenFilled`), and on X11 the window in front does (x11-full-screen.ts, where the system has `xprop`): both are
 *  known a moment later, so what was last heard counts here. */
function filledNow(s: Surface): boolean {
  if (process.platform !== "darwin" && !headless) return s.filled;
  if (headless) return false;
  if (windowList === null) windowList = loadWindowList(join(here, "native", "screen.node"), log);
  if (screens === null) screens = loadScreens(join(here, "native", "screen.node"), log);
  if (windowList === undefined) return false;
  const display = screen.getDisplayMatching(s.win.getBounds());
  try { return appFills(display, windowList.onScreen(), housingFor(display.id, screens)?.height ?? 0, (pid) => pid === process.pid); } catch { return false; }
}
/** Looks once a second while the surface wants to show, and at once when the person changes to another space. */
function lookForFullScreen(s: Surface): void {
  const wants = !headless && session_ !== "wayland" && s.wantsVisible === true && !s.overFullScreen && modeOf(s) !== "hidden" && !screenIsLocked;
  if (!wants) { clearInterval(s.look); s.look = undefined; return; }
  if (s.look !== undefined) return;
  s.look = setInterval(() => lookNow(s), process.platform === "linux" ? 2_000 : 1_000);
  if (process.platform !== "darwin") lookNow(s);
}
function lookNow(s: Surface): void {
  if (s.win.isDestroyed()) { clearInterval(s.look); s.look = undefined; return; }
  if (process.platform === "darwin") return fills(s, filledNow(s));
  const client = pair.client;
  const asked = process.platform === "linux" ? x11FullScreen()
    : client === undefined ? Promise.resolve(false) : client.request<{ filled: boolean }>("host.screenFilled", {}, 3_000).then((r) => r.filled);
  void asked.catch(() => false).then((filled) => { if (!s.win.isDestroyed()) fills(s, filled); });
}
function fills(s: Surface, filled: boolean): void {
  if (filled === s.filled) return;
  s.filled = filled;
  applyVisibility(s);
}

/** The main window's front state changed: the surfaces that step aside follow it at once; the placement of the waiting cards, and
 *  every surface's part (the island lets go of its cards), follow once the state has held a beat going out (card-place.ts). */
function followFront(): void {
  for (const s of surfaces.values()) applyVisibility(s);
  frontWatcher.event();
}
const frontWatcher = new FrontWatcher({
  read: () => mainWindowFront(mainState()),
  changed: (front) => { presence.settled(front); tellSurfaces(); movePendingCards(); void reportPresence(); },
  settleMs: 120,
});
const surfaces = new Map<string, Surface>();

/** The surfaces and background parts that kept stopping, by their ref: put away, and opened again when the person asks for one or after a while. None has
 *  a place that could say so, as a panel's has. */
const gaveUp = new Map<string, ReturnType<typeof setTimeout>>();
/** One of them stopped once too often. False for any other window. */
function surfaceGaveUp(windowId: number): boolean {
  const ref = [...surfaces, ...backgrounds].find(([, x]) => !x.win.isDestroyed() && x.win.id === windowId)?.[0];
  if (ref === undefined) return false;
  if (gaveUp.has(ref)) return true;
  const timer = setTimeout(() => openAnew(ref), STAYED_UP_MS);
  timer.unref?.();
  gaveUp.set(ref, timer);
  log(`surface: ${ref} keeps stopping; it is opened again in ${STAYED_UP_MS / 60_000} minutes, or when it is asked for`);
  const s = surfaces.get(ref);
  if (s !== undefined) applyVisibility(s);
  // A card placed there is placed again now.
  replacer.lost(windowId, true);
  refreshTray();
  return true;
}
/** One that gave up gets a window of its own again, as at the app's start. */
function openAnew(ref: string): void {
  clearTimeout(gaveUp.get(ref));
  if (!gaveUp.delete(ref)) return;
  const s = surfaces.get(ref), b = backgrounds.get(ref);
  if (s !== undefined) { clearInterval(s.poll); clearInterval(s.look); }
  surfaces.delete(ref);
  backgrounds.delete(ref);
  for (const w of [s?.win, b?.win]) if (w !== undefined && !w.isDestroyed()) w.destroy();
  if (s !== undefined) syncSurfaces();
  if (b !== undefined) syncBackgrounds();
  refreshTray();
}
/** The surface as the person asks for it (the tray's line, the four-finger tap): one that gave up is there again, and not put away. */
function askedFor(s: Surface): Surface | undefined {
  if (!gaveUp.has(s.ref)) return undefined;
  openAnew(s.ref);
  const again = surfaces.get(s.ref);
  if (again !== undefined && modeOf(again) === "hidden") setSurfaceMode(again, "auto", "from the tray");
  return again ?? s;
}

/** The app's one mute over all plugin sound: every page of the app (the bots' voices in the main window, a background part's
 *  sound) is muted at once and stays muted as new ones open. The choice is kept across restarts. */
function setSoundMuted(on: boolean): void {
  if (prefs.soundMuted === on) return;
  prefs = { ...prefs, soundMuted: on };
  writePrefs(prefsFile(), prefs, log);
  for (const c of webContents.getAllWebContents()) if (!c.isDestroyed()) c.setAudioMuted(on);
  if (trayState !== undefined) { trayState = { ...trayState, soundMuted: on }; tray?.show(trayState); }
  log(`audio: all plugin sound ${on ? "muted" : "unmuted"} from the tray`);
}

// Parts kept in the background (`app.background`): each in a hidden window of its own, with the core root that places just
// that entry. Created when the part may run, destroyed when it may not (the plugin stopped, turned off or removed), and
// independent of the main window: closing it changes nothing here. Never shown, never focused, never slowed while hidden; a window
// may start sound with no press only when its plugin holds `audio` (the other windows' autoplay policy still wants one).
const backgrounds = new Map<string, { win: BrowserWindow; audio: boolean; microphone: boolean }>();
/** The frame and the frames it sits in, as the ids a press is credited to (the window's main frame left out). */
function frameChainOf(f: Electron.WebFrameMain | null): string[] {
  const out: string[] = [];
  for (let cur: Electron.WebFrameMain | null = f; cur !== null && !cur.detached && cur.parent !== null && out.length < 8; cur = cur.parent) out.unshift(`${cur.processId}:${cur.routingId}`);
  return out;
}

/** A background part's window has no input of its own: it never earns a send's allowance. */
function isBackgroundWindow(id: number): boolean {
  for (const b of backgrounds.values()) if (!b.win.isDestroyed() && b.win.id === id) return true;
  return false;
}

function syncBackgrounds(): void {
  // lane HS: only where the mount puts the background parts.
  const wanted = mountNow.background ? runtime.backgroundEntries() : [];
  for (const [ref, b] of [...backgrounds]) {
    const now = wanted.find((w) => w.ref === ref);
    // A plugin whose `audio` changed gets a new window: the autoplay policy is fixed at a window's creation. So does one whose
    // `microphone` changed: a stream it already has open would keep recording after the capability went.
    if (now !== undefined && now.audio === b.audio && now.microphone === b.microphone && !b.win.isDestroyed()) continue;
    backgrounds.delete(ref);
    if (!b.win.isDestroyed()) b.win.destroy();
    log(`background: ${ref} stopped`);
  }
  for (const w of wanted) {
    if (backgrounds.has(w.ref)) continue;
    clearTimeout(gaveUp.get(w.ref));
    gaveUp.delete(w.ref);
    const win = new BrowserWindow({
      show: false, width: 64, height: 64, frame: false, focusable: false, skipTaskbar: true, paintWhenInitiallyHidden: true,
      title: `${identity.productName} background`,
      webPreferences: webPreferences({ preload: join(here, "preload.cjs"), partition: UI_PARTITION, headless: false, offscreen: false, background: true, autoplay: w.audio }),
    });
    watchWindow(win);
    if (prefs.soundMuted) win.webContents.setAudioMuted(true);
    win.setIgnoreMouseEvents(true);
    backgrounds.set(w.ref, { win, audio: w.audio, microphone: w.microphone });
    const id = win.id;
    runtime.openWindow(id, { material: "none", surface: { id: w.ref, ref: w.ref, spot: "app.background" } });
    win.on("closed", () => {
      runtime.closeWindow(id);
      if (backgrounds.get(w.ref)?.win === win) backgrounds.delete(w.ref);
    });
    void win.loadURL(`moss-core://app/?surface=${encodeURIComponent(w.ref)}`);
    log(`background: ${w.ref} started${w.audio ? " (may play sound)" : ""}`);
  }
}
app.on?.("before-quit", () => { for (const b of backgrounds.values()) if (!b.win.isDestroyed()) b.win.destroy(); });

/** The switches of the plugins whose window says `when.setting` or `when.anySetting`. A surface whose plugin's settings aren't known yet
 *  stays closed until they are; a change of one of that plugin's settings (`plugin_settings_changed`, its key only) reads them again.
 *  Nothing is opened for a person who never turned the setting on. */
const surfaceSwitches = new SurfaceSwitches({
  ask: (id) => pair.client?.request<{ settings?: SwitchView[] }>("plugin.settings.get", { id }, 10_000).then((r) => r.settings ?? []),
  changed: () => syncSurfaces(),
  failed: (id, err) => log(`surface: ${id}'s settings couldn't be read (${why(err)}); its surfaces stay as they are`),
});
function syncSurfaces(): void {
  // lane HS: only where the mount puts the screen's surfaces (one island: the host's once it runs).
  const wanted = (mountNow.surfaces ? runtime.surfaceEntries() : []).filter((w) => {
    // On Wayland a surface is a framed window the person places: one that is meant to stand anywhere, see-through, isn't opened there.
    if (w.moves && session_ === "wayland") return false;
    if (!w.moves && besideInstalled()) return false;
    const holds = surfaceSettingHolds(w.setting, surfaceSwitches.of(w.pluginId), w.anySetting);
    if (holds === undefined) surfaceSwitches.first(w.pluginId);
    return holds === true;
  });
  // By ref: a plugin's copy of an entry id another plugin has (a folder-installed copy of the island) is its own surface.
  for (const [ref, s] of [...surfaces]) {
    if (wanted.some((w) => w.ref === ref)) continue;
    clearInterval(s.poll);
    clearInterval(s.look);
    surfaces.delete(ref);
    surfaceModes.delete(ref);
    const gone = s.win.isDestroyed() ? undefined : s.win.id;
    if (!s.win.isDestroyed()) s.win.destroy();
    log(`surface: ${ref} closed`);
    // A card placed there is placed again now, not when the window's own "closed" arrives (and its frames never answer again).
    if (gone !== undefined) replacer.lost(gone, true);
    refreshTray();
  }
  for (const w of wanted) {
    if (surfaces.has(w.ref)) continue;
    clearTimeout(gaveUp.get(w.ref));
    gaveUp.delete(w.ref);
    log(`surface: ${w.ref} opened`);
    // A surface floats above everything, on every Space, when its plugin holds `overlay` (its OK card says so); no id decides it.
    const floats = w.floats;
    const wayland = session_ === "wayland";
    const win = new BrowserWindow(surfaceWindowPlan({
      surface: { ...w.window, alwaysOnTop: floats && w.window.alwaysOnTop === true },
      title: `${identity.productName} ${w.id}`,
      // A capture run's surfaces and the background host's headless ones draw offscreen (window.ts `surfaceDrawsOffscreen`: the
      // host's never-shown island stopped drawing after a resize and read nothing for a press); a measuring run's are shown
      // invisible instead, and a real build's are shown.
      webPreferences: webPreferences({ preload: join(here, "preload.cjs"), partition: UI_PARTITION, headless: headless && invisible === undefined && !visibleSurface(visibleXvfb.on, w.id), offscreen: surfaceDrawsOffscreen({ headless, measuring: invisible !== undefined || visibleSurface(visibleXvfb.on, w.id), capture: args.capture !== undefined, host: program === "host" }) }),
      wayland,
    }));
    watchWindow(win);
    // `skipTransformProcessType`: without it Electron hides the Dock icon while the window shows, which fights
    // `syncActivation`.
    if (process.platform === "darwin" && floats) {
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: !w.moves, skipTransformProcessType: true });
      // It belongs to the screen, not to the windows: Mission Control would lay it out among them, away from the camera.
      win.setHiddenInMissionControl(true);
    }
    if (floats && !wayland && w.window.alwaysOnTop === true) win.setAlwaysOnTop(true, process.platform === "darwin" && !w.moves ? "status" : "floating");
    // Out of pictures and recordings of the screen until its part asks (macOS and Windows; Linux has no such word).
    if (w.moves) win.setContentProtection(true);
    const placement = w.window.placement?.[os];
    const s: Surface = {
      win, id: w.id, ref: w.ref, pluginId: w.pluginId, floats, cards: w.cards, stepsAside: w.stepsAside, tap: w.tap, moves: w.moves, stands: false, withApps: w.withApps, size: { width: 480, height: 320 }, overFullScreen: false, inPictures: false, filled: false, regions: [], ...(placement !== undefined ? { placement } : {}),
      // macOS and Windows forward the cursor's moves to a window that ignores the mouse (`forward`).
      clicks: new ClickThrough((ignore) => {
        if (!win.isDestroyed()) win.setIgnoreMouseEvents(ignore, ignore ? { forward: true } : undefined);
      }),
    };
    // Forwarded moves are the fast path. A Mac panel may miss moves while another app is active.
    win.webContents.on("before-mouse-event", (_event, mouse) => {
      if (mouse.type === "mouseMove" || mouse.type === "mouseEnter") s.clicks.move({ x: mouse.x, y: mouse.y });
      else if (mouse.type === "mouseLeave") s.clicks.move(undefined);
    });
    // Only notes when a key last went to this window (island-key.ts); it never stops one.
    win.webContents.on("before-input-event", () => { lastKeyAt.set(win.id, Date.now()); });
    surfaces.set(w.ref, s);
    const id = win.id;
    runtime.openWindow(id, { material: "none", surface: { id: w.id, ref: w.ref } });
    win.on("closed", () => {
      clearInterval(s.poll);
      clearInterval(s.look);
      runtime.closeWindow(id);
      if (surfaces.get(w.ref) === s) surfaces.delete(w.ref);
    });
    place(s, w.moves ? [s.size.width, s.size.height] : win.getSize());
    applyLegacyHidden(s);
    refreshTray();
    void win.loadURL(`moss-core://app/?surface=${encodeURIComponent(w.id)}`);
  }
}

/** The display the surfaces sit on: the primary one, or the host idle row's stand-in for it (its screen seam, set only in a headless
 *  test-marked or acceptance build; undefined on every other run). */
let testDisplay: { bounds: Electron.Rectangle; workArea: Electron.Rectangle; notch: Rect | null } | undefined;
function surfaceDisplay(): { id: number; bounds: Electron.Rectangle; workArea: Electron.Rectangle; notch?: Rect | null } {
  const d = screen.getPrimaryDisplay();
  return testDisplay === undefined ? d : { id: d.id, ...testDisplay };
}

/** The display a surface the person moves stands on, and what is kept of it there. */
function movedOn(s: Surface): { display: Electron.Display; kept: ReturnType<typeof placesOf> } {
  const kept = placesOf(s);
  return { display: displayFor(kept, screen.getAllDisplays(), screen.getPrimaryDisplay()), kept };
}
const placesOf = (s: Surface) => prefs.places?.[s.ref];
/** Notes where it stands now, and its size there. */
function keepPlace(s: Surface, zoom?: number): void {
  const bounds = s.win.getBounds(), display = screen.getDisplayMatching(bounds), kept = placesOf(s);
  const before = movedOn(s);
  const now = zoom ?? before.kept?.at[displayKey(before.display)]?.zoom ?? 1;
  prefs = { ...prefs, places: { ...prefs.places, [s.ref]: notePlace(kept, display, bounds, now) } };
  writePrefs(prefsFile(), prefs, log);
}

function place(s: Surface, [width, height]: number[]): void {
  if (s.moves) {
    s.size = { width: width!, height: height! };
    const { display, kept } = movedOn(s);
    s.win.setBounds(placeOn(display, kept?.at[displayKey(display)], s.size, s.placement, s.stands ? standLine(display, process.platform) : undefined));
    return;
  }
  const display = surfaceDisplay();
  s.win.setBounds(surfacePlacement({ ...(s.placement !== undefined ? { placement: s.placement } : {}), size: { width: width!, height: height! }, display: display.bounds, workArea: display.workArea }));
}

function steerSurface(windowId: number, request: Record<string, unknown>): void {
  // (Its shape alone is no line: it comes with every move the figure makes.)
  if (Object.keys(request).some((k) => k !== "ref" && k !== "mask")) log(`surface: a request ${Object.keys(request).filter((k) => k !== "ref").join(",")}${typeof request.visible === "boolean" ? ` visible=${request.visible}` : ""}${headless ? " (headless)" : ""}`);
  const entry = [...surfaces].find(([, s]) => !s.win.isDestroyed() && s.win.id === windowId);
  if (entry === undefined) return;
  const [, s] = entry;
  if (s.moves) return steerMovable(s, request);
  const id = s.id;
  const trusted = s.floats;
  const wayland = session_ === "wayland";
  // A whole place on the screen, kept on its display (on Wayland the compositor may ignore where).
  const display = surfaceDisplay();
  const sizeBefore = s.win.getSize();
  const bounds = request.bounds === undefined ? undefined : surfaceBounds(request.bounds, display, trusted);
  if (bounds !== undefined) {
    s.win.setBounds(bounds);
    log(`surface: ${id} bounds ${bounds.width}x${bounds.height}`);
  } else if (request.width !== undefined || request.height !== undefined) {
    const [w, h] = s.win.getSize();
    const size = surfaceSize(request, { width: w!, height: h! }, { trusted, workArea: surfaceDisplay().workArea });
    place(s, [size.width, size.height]);
    log(`surface: ${id} sized to ${size.width}x${size.height}`);
  }
  // On Wayland a surface is a normal window: it takes every click inside it.
  if (request.regions !== undefined && !wayland) {
    const [w, h] = s.win.getSize();
    s.regions = checkRegions(request.regions, { width: w!, height: h! });
  }
  if (typeof request.visible === "boolean") s.wantsVisible = request.visible;
  if (typeof request.visible === "boolean") applyVisibility(s);
  else clickThrough(s);
  handKeyBackAfterShrink(s, sizeBefore);
}

/** A surface the person moves: its size, its shape, the person's drag, and what it asks of full screens and pictures. */
function steerMovable(s: Surface, request: Record<string, unknown>): void {
  if (typeof request.stands === "boolean" && request.stands !== s.stands) { s.stands = request.stands; place(s, [s.size.width, s.size.height]); }
  if (request.width !== undefined || request.height !== undefined) place(s, Object.values(surfaceSize(request, s.size, { trusted: s.floats, workArea: movedOn(s).display.workArea })));
  if (request.zoom !== undefined) {
    const { display, kept } = movedOn(s);
    const was = kept?.at[displayKey(display)] ?? notePlace(undefined, display, s.win.getBounds(), 1).at[displayKey(display)]!;
    s.win.setBounds(placeOn(display, { ...was, zoom: zoomOf(request.zoom) }, s.size, s.placement, s.stands ? standLine(display, process.platform) : undefined));
    keepPlace(s, zoomOf(request.zoom));
    tellSurfaces();
  }
  if (request.mask !== undefined) { const mask = checkMask(request.mask); if (mask === undefined) delete s.mask; else s.mask = mask; }
  if (typeof request.overFullScreen === "boolean" && request.overFullScreen !== s.overFullScreen) {
    s.overFullScreen = request.overFullScreen;
    if (process.platform === "darwin" && s.floats) s.win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: s.overFullScreen, skipTransformProcessType: true });
  }
  if (typeof request.inPictures === "boolean" && request.inPictures !== s.inPictures) { s.inPictures = request.inPictures; s.win.setContentProtection(!s.inPictures); scheduleSurfacesReport(); }
  if (typeof request.visible === "boolean") s.wantsVisible = request.visible;
  if (request.move === true) startMove(s);
  if (typeof request.away === "boolean" && (request.away || s.floats)) setSurfaceMode(s, request.away ? "hidden" : "auto", request.away ? "by the person, on it" : "by the person, in its settings");
  applyVisibility(s);
}

/** The person's press on it moves it, by the presses and the cursor this process reads itself (window-drag.ts). */
function startMove(s: Surface): void {
  const [x, y] = s.win.getPosition();
  const r = windowDrags.startSurface(s.win.id, { cardPending: sealed.anyPending(), window: { x: x ?? 0, y: y ?? 0 } });
  if (!r.ok) { log(`surface: ${s.ref} wasn't moved (${r.why})`); return; }
  s.clicks.hold(true, undefined);
  const cursor = cursorPoint(s.win.id);
  if (cursor !== undefined) dragMove(s.win.id, cursor);
}
/** The person let go of it: it stands here from now on. */
function movedSurface(windowId: number): void {
  const s = [...surfaces.values()].find((x) => x.moves && !x.win.isDestroyed() && x.win.id === windowId);
  if (s === undefined) return;
  s.clicks.hold(false, undefined);
  keepPlace(s);
  tellSurfaces();
  clickThrough(s);
}

/** Last key event per surface window (island-key.ts). */
const lastKeyAt = new Map<number, number>();
/** A focusable island that shrank while key with no card pending hands key back (off macOS; island-key.ts). */
function handKeyBackAfterShrink(s: Surface, before: number[]): void {
  if (s.win.isDestroyed()) return;
  const [w, h] = s.win.getSize();
  const act = islandKeyHandBack({ platform: process.platform, isIsland: s.cards, focused: s.win.isFocused(), pendingHere: islandHoldsCard() || sealed.pendingHeldIn(s.win.id).length > 0, shrank: boundsShrank({ width: before[0]!, height: before[1]! }, { width: w!, height: h! }), msSinceKey: Date.now() - (lastKeyAt.get(s.win.id) ?? Number.NEGATIVE_INFINITY) });
  if (act === "none") return;
  const back = focusBack.hiding(s.win.id, true);
  giveKeyBack(s.win, back === undefined ? undefined : BrowserWindow.fromId(back), s.ref, log);
}

/** The OS-wide half of the overlap check (overlap.ts, R12): which of our programs' windows lies over the place the person
 *  just pressed in window `windowId` (another app's window never counts), named by which (this program or another of ours,
 *  never a title), or undefined when none does. A keyboard press has no point and isn't checked here. With no window list
 *  (Windows, Linux, a Mac without the add-on built) the in-page check stands alone (said once). A headless run (a test's,
 *  among other runs' windows) counts its own windows only. */
let windowList: WindowList | undefined | null = null;
let overlapUnread = false;
let overlapRead = false;
function osCoverOf(windowId: number | undefined, press: { x: number; y: number } | undefined): { name: ReturnType<typeof coverName>; advice: string } | undefined {
  if (windowId === undefined) return undefined;
  if (windowList === null) windowList = loadWindowList(join(here, "native", "screen.node"), log);
  const win = BrowserWindow.fromId(windowId);
  const id = win === null || win.isDestroyed() ? undefined : windowIdOfMediaSource(win.getMediaSourceId());
  if (windowList === undefined || win === null || id === undefined) {
    if (!overlapUnread) { overlapUnread = true; log(`overlap: the OS window list wasn't read for a press (${windowList === undefined ? "no window list here" : "no window id"}); the in-page check stands alone`); }
    return undefined;
  }
  const list = windowList;
  // The press's own point, saved when its "received" came (press-point.ts): an answer up to PRESS_BOUND_MS late is still checked at it.
  const down = press;
  const content = win.getContentBounds();
  const own = new Map<number, { origin: { x: number; y: number }; regions?: readonly Rect[] }>();
  for (const s of surfaces.values()) {
    if (s.win.isDestroyed()) continue;
    const sid = windowIdOfMediaSource(s.win.getMediaSourceId());
    const b = s.win.getContentBounds();
    if (sid !== undefined) own.set(sid, { origin: { x: b.x, y: b.y }, regions: s.mask !== undefined ? maskRects(s.mask, b) : s.regions });
  }
  const ours = (pid: number): boolean => pid === process.pid || (!headless && isOurProgram(list.bundleOf(pid)));
  // A read that throws fails open (the press goes on to the page's own fresh reading), said once.
  const r = pressCoverRead({ point: down === undefined ? undefined : { x: content.x + down.x, y: content.y + down.y }, read: () => list.above(id), ours, own });
  if (r.failed !== undefined) {
    if (!overlapUnread) { overlapUnread = true; log(`overlap: the OS window list couldn't be read for a press (${r.failed}); the in-page check stands alone`); }
    return undefined;
  }
  const above = r.above ?? [];
  // Said once (counts only): the OS's list was read for a press.
  if (!overlapRead) { overlapRead = true; log(`overlap: the OS window list read for a press (${above.length} above, ${above.filter((w) => w.pid === process.pid).length} of this program's own${headless ? "; headless: its own only" : ""}${down === undefined ? "; no point: a keyboard press" : ""})`); }
  if (r.cover === undefined) return undefined;
  let bundle: string | undefined;
  try { bundle = r.cover.pid === process.pid ? undefined : list.bundleOf(r.cover.pid); } catch { bundle = undefined; }
  const name = coverName(r.cover, process.pid, bundle);
  return { name, advice: coverAdvice(name) };
}

/** A press over a sealed button that no sealed page heard (sealed-miss.ts): Chromium handed the mouse-down over a drawn, visible
 *  button to the document that embeds it, or to none. The button's page is told to say "press again"; nothing is answered. The
 *  buttons' places: each pending sealed frame of the window that reported itself visible measures its own buttons, and each
 *  document above it says where its iframe sits (a plugin's document lying about it can only move where the app looks). */
const missWatch = new MissWatch();
/** Each window's latest mouse-down in window coordinates (from the screen point; the event's own x/y are its target widget's). */
const windowDowns = new Map<number, { x: number; y: number; at: number }>();
/** Each sealed press's own point, saved at its "received" (press-point.ts). */
const pressPoints = new PressPoints();
async function noticeMissedPress(win: BrowserWindow, windowId: number): Promise<void> {
  const point = missWatch.missed(windowId);
  if (point === undefined || win.isDestroyed()) return;
  const within = <T,>(p: Promise<T>): Promise<T | null> => Promise.race([p.catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), 500))]);
  const buttons: { frame: Electron.WebFrameMain; token: string; option: string | undefined; box: Box }[] = [];
  for (const { frame: f, url: fUrl } of liveFrames(win.webContents, log)) {
    let token: string | null = null;
    try { const u = new URL(fUrl); token = u.protocol === "moss-sealed:" && u.host === "card" ? u.searchParams.get("token") : null; } catch { token = null; }
    if (token === null || !sealed.isTokenVisible(token)) continue;
    const cardId = sealed.cardOf(token);
    if (cardId === undefined || !sealed.isPending(cardId)) continue;
    // The page's own buttons, in its own viewport (a page of ours).
    const own = await within(f.executeJavaScript(`[...document.querySelectorAll(".seal-button")].map((b) => { const r = b.getBoundingClientRect(); return { option: b.dataset.option ?? null, x: r.x, y: r.y, width: r.width, height: r.height }; })`, true) as Promise<unknown>);
    if (!Array.isArray(own)) continue;
    // Each document above it: where its iframe sits (the frame found by its own address, which carries its token).
    const offsets: { x: number; y: number }[] = [];
    let ok = true;
    for (let child = f, parent = f.parent; parent !== null; child = parent, parent = parent.parent) {
      const at = await within(parent.executeJavaScript(`(() => { const f = [...document.querySelectorAll("iframe")].find((x) => x.src === ${JSON.stringify(child.url)}); if (!f) return null; const r = f.getBoundingClientRect(); return { x: r.x + f.clientLeft, y: r.y + f.clientTop }; })()`, false) as Promise<unknown>);
      if (at === null || typeof at !== "object" || typeof (at as { x?: unknown }).x !== "number" || typeof (at as { y?: unknown }).y !== "number") { ok = false; break; }
      offsets.push(at as { x: number; y: number });
    }
    if (!ok) continue;
    for (const b of own as { option?: unknown; x?: unknown; y?: unknown; width?: unknown; height?: unknown }[]) {
      if (typeof b.x !== "number" || typeof b.y !== "number" || typeof b.width !== "number" || typeof b.height !== "number") continue;
      buttons.push({ frame: f, token, option: typeof b.option === "string" ? b.option : undefined, box: rectInWindow(inWindow({ x: b.x, y: b.y, width: b.width, height: b.height }, offsets), textFactorOf(windowId)) });
    }
  }
  const hit = buttonAt(point, buttons);
  if (hit === undefined) return;
  log(`sealed: a press over ${sealed.cardOf(hit.token) ?? "?"} ${sealed.elementOf(hit.token) ?? "?"} in ${surfaceName(windowId)} reached no sealed page; it says press again`);
  await within(hit.frame.executeJavaScript(`window.__mossNotReady?.(${JSON.stringify(hit.option ?? null)})`, true) as Promise<unknown>);
}

/** A part's sealed button page that never says it shows (lane SV). Chromium can leave an out-of-process frame with the embedding
 *  document's view of it as it was when the frame was made: on a loaded machine (seen on every busy GitHub macOS runner, and
 *  here under load) the button's page never draws a frame (its timeline stays at 0, its observer delivers nothing), or draws but
 *  keeps the "no room" reading of the 0x0 frame it started in. Resizing or moving the frame doesn't send it again; a change of
 *  the frame element's own visibility does. So a loaded button page that has not said "visible" by each mark below gets that
 *  change: its frame is hidden for 200 ms and shown again (the element's own inline visibility put back; two of the embedder's
 *  frames hidden were not enough on a runner: run 44175337048).
 *  Only a page that has never said "visible" since it loaded: one that did is current, and a later "not visible" is its own
 *  reading (a cover, a scroll), where hiding its frame could take a press away (run 44179342697). It only makes the page's
 *  reading current: a covered, see-through, clipped or scrolled-away button still reads as not showing (IntersectionObserver v2
 *  measures it again), and a press still needs its own fresh reading. Twice at most per load,
 *  never on a timer of its own after that; a part that undoes it only leaves its card to the fallback. */
const SEALED_REDRAW_AT_MS: readonly number[] = [700, 2000];
function watchSealedDraw(processId: number, routingId: number): void {
  const f = webFrameMain.fromId(processId, routingId);
  if (f === undefined || f === null || f.parent === null) return;
  let token: string | null = null;
  try { const u = new URL(f.url); token = u.protocol === "moss-sealed:" && u.host === "card" ? u.searchParams.get("token") : null; } catch { token = null; }
  if (token === null || sealed.elementOf(token)?.startsWith("button:") !== true) return;
  const url = f.url;
  const t = token;
  for (const at of SEALED_REDRAW_AT_MS) setTimeout(() => void redrawSealed(processId, routingId, url, t, at), at);
}
async function redrawSealed(processId: number, routingId: number, url: string, token: string, at: number): Promise<void> {
  const f = webFrameMain.fromId(processId, routingId);
  if (f === undefined || f === null || f.detached || f.url !== url || f.parent === null || f.parent.detached) return;
  // A page that said "visible" once reads itself: it is current, and what hides it now (a cover, a scroll) is its reading's to say.
  const cardId = sealed.cardOf(token);
  if (cardId === undefined) return;
  const settled = () => sealedEverSeen.has(token) || sealed.isTokenVisible(token) || !sealed.isPending(cardId);
  if (settled()) return;
  const contents = webContents.fromFrame(f);
  const win = contents === undefined ? null : BrowserWindow.fromWebContents(contents);
  // Not "is the window shown": a headless run's surfaces (the background host's island, the pill) draw and read themselves with
  // the window not shown, and a page in a window that draws nothing takes the change as nothing.
  if (win === null || win.isDestroyed()) return;
  const within = (p: Promise<unknown>, ms: number): Promise<boolean> => Promise.race([p.then((v) => v === true, () => false), new Promise<false>((r) => setTimeout(() => r(false), ms))]);
  const did = await redraw({
    settled,
    hasRoom: () => sealedHasRoom.has(token),
    lookAgain: () => within(f.executeJavaScript(lookAgainScript(), false), LOOK_AGAIN_MS + 100),
    hide: async () => !f.detached && f.parent !== null && !f.parent.detached && within(f.parent.executeJavaScript(hideScript(url), false), 500),
  });
  if (did === "settled") return;
  log(`sealed: ${cardId} ${sealed.elementOf(token) ?? "?"} in ${surfaceName(win.id)} said nothing visible ${at} ms after it loaded: its frame ${did === "hidden" ? "was hidden and shown again so its page reads itself again" : did === "reads itself" ? "was left alone, its page reads itself" : "wasn't found in its embedder"}`);
}

/** The screen add-on (macOS), for the camera housing; undefined where there is none. */
let screens: ReturnType<typeof loadScreens> | null = null;

/** A surface window's environment: the OS, the display server, its display (the primary one, where surfaces sit), and
 *  the camera housing, which the screen add-on reads (null where there is none). */
function surfaceEnvironment(windowId: number): SurfaceEnvironment | undefined {
  if (![...surfaces.values()].some((s) => !s.win.isDestroyed() && s.win.id === windowId)) return undefined;
  const own = [...surfaces.values()].find((s) => s.moves && !s.win.isDestroyed() && s.win.id === windowId);
  const moved = own === undefined ? undefined : movedOn(own);
  const d: ReturnType<typeof surfaceDisplay> = moved?.display ?? surfaceDisplay();
  if (screens === null) screens = loadScreens(join(here, "native", "screen.node"), log);
  return { ...(moved !== undefined ? { zoom: moved.kept?.at[displayKey(moved.display)]?.zoom ?? 1 } : {}), os, ...(session_ !== undefined ? { session: session_ } : {}), display: { bounds: d.bounds, workArea: d.workArea, notch: d.notch !== undefined ? d.notch : housingFor(d.id, screens) }, mainFront: (program === "host" ? windowHoldsCard() || engineFront : mainWindowFront(mainState())) && !islandHoldsCard() } as SurfaceEnvironment; // `mainFront` rides along: the SDK's declaration doesn't name it (the island reads it)
}

/** The displays changed: each surface's part hears its environment as it is now. */
function tellSurfaces(): void {
  for (const s of surfaces.values()) {
    if (s.win.isDestroyed()) continue;
    const environment = surfaceEnvironment(s.win.id);
    if (environment !== undefined) runtime.surfaceMessage(s.win.id, { type: "surface-environment", environment });
  }
}

/** Recheck the screen point on every resize, even under a stationary cursor. On macOS also sample while a card
 *  is out so missing a forwarded move cannot strand the panel in ignore mode. The idle strip needs no timer. */
function clickThrough(s: Surface): void {
  clearInterval(s.poll);
  s.poll = undefined;
  // A measuring run's surfaces stay deaf to the mouse (they are invisible): no click-through to toggle.
  if (s.win.isDestroyed() || invisible !== undefined) return;
  const cursor = () => {
    const c = screen.getCursorScreenPoint();
    const b = s.win.getBounds();
    const at = { x: c.x - b.x, y: c.y - b.y };
    return at.x >= 0 && at.y >= 0 && at.x < b.width && at.y < b.height ? at : undefined;
  };
  const shape = s.mask;
  if (shape !== undefined) s.clicks.follow((at) => { const [width, height] = s.win.getSize(); return inMask(at, shape, { width: width!, height: height! }); }, s.win.isVisible(), cursor());
  else s.clicks.set(s.regions, s.win.isVisible(), cursor());
  if (s.cards) sayScreenCard();
  // Nobody can point at it now (the screen is locked, the computer sleeps, it is hidden): the cursor is looked up again once somebody can (`watchWindow`).
  if (windowPause.isPaused(s.win.id)) return;
  const macCard = process.platform === "darwin" && s.cards && (s.regions.length > 1 || islandHoldsCard());
  // One that moves is looked at on every system: a panel of an app that isn't active misses moves, and its shape moves by itself.
  // The nearer the cursor, the oftener, so that a quick click meets the window as its shape says.
  if (s.moves && s.clicks.active) {
    let fast = false;
    const look = (): void => {
      if (s.win.isDestroyed()) return;
      const near = cursorNear(screen.getCursorScreenPoint(), s.win.getBounds());
      s.clicks.move(cursor());
      if (near === fast) return;
      fast = near;
      clearInterval(s.poll);
      s.poll = setInterval(look, fast ? CLICK_THROUGH_NEAR_MS : CLICK_THROUGH_POLL_MS);
    };
    s.poll = setInterval(look, CLICK_THROUGH_POLL_MS);
  } else if ((process.platform === "linux" || macCard) && s.clicks.active) {
    s.poll = setInterval(() => {
      if (!s.win.isDestroyed()) s.clicks.move(cursor());
    }, macCard ? 16 : CLICK_THROUGH_POLL_MS);
  }
}

/** The menu broker's gate: menus open only right after the user's click or key press in that window, one at a time. */
const menus = new MenuGate();
/** The presses a clipboard write may follow (ui/clipboard.ts). */
const copies = new CopyPresses();

/** Each plugin layer's own connection to the core (its plugin API). */
/** The watches each frame opened on its plugin's connection: a frame's going ends them (ui/frame-watches.ts). */
const frameWatches = new FrameWatches();
/** The watches open on a `browser.*` call (their values are the MOSS Browser's events), and the visible parts that
 *  subscribed to the `browser` area (browser-calls.ts). */
const browserWatches = new Set<string>();
const browserAreaFrames = new BrowserAreaFrames();
/** The tab each part's own browser view is bound to (browser-calls.ts `ViewBindings`). */
const viewBindings = new ViewBindings();
const layerLinks = new LayerLinks({
  appClient: () => pair?.client,
  dial: () => dialDaemon(daemonEndpoint(home)),
  appToken: () => readAppToken(home, env),
  pid: process.pid,
  appVersion: app.getVersion(),
  onEvent: (pluginId, method, params) => {
    const e = params as { type?: unknown; terminalId?: unknown; data?: unknown; exited?: unknown } | undefined;
    if (method === CORE_EVENT_NOTIFICATION && e?.type === "terminal_output" && typeof e.terminalId === "string") {
      pasteModes.output(e.terminalId, typeof e.data === "string" ? e.data : "", e.exited !== undefined);
    }
    if (method === CORE_EVENT_NOTIFICATION && e?.type === "card_pending") {
      const id = (params as { card?: { id?: unknown } }).card?.id;
      if (typeof id === "string") noteTold(id, pluginId);
    }
    // The MOSS Browser's events go only to the plugin's documents the user can see (browser-calls.ts).
    runtime.pluginMessage(pluginId, { type: "api-event", pluginId, method, params }, method === CORE_EVENT_NOTIFICATION && isBrowserEvent(params, browserWatches) ? { visibleOnly: true } : {});
  },
  log,
});

/** The terminals' trusted input: each window's key presses as the main process saw them, and each terminal's paste
 *  mode from its output (terminal-input.ts). The record is per focused frame (the review's S2), and a frame's record
 *  goes with the frame: each WebContents recent frame ids are kept, so a navigation (the same frame, a new document)
 *  and a gone renderer both forget them, beside each entry's own second. */
const keys = new KeyLog();
const pasteModes = new PasteModes();
/** The frame ids a WebContents's own pages saw keys in, keyed by the window's id, for forgetting them whole. */
const keyFrames = new Map<number, Set<string>>();

async function terminalInput(windowId: number, frameId: string, pluginId: string, terminalId: string, input: { kind: "key"; key: string } | { kind: "paste" }): Promise<void> {
  if (input.kind === "key") {
    const seen = keys.take(frameId, input.key);
    if (seen === undefined) throw new LayerError("only a key press the app saw in this frame reaches a terminal");
    const data = keyBytes(seen, process.platform);
    if (data !== undefined) await layerLinks.hand(pluginId, "terminal.write", { terminalId, data });
    return;
  }
  // The paste door: the chord the app saw in this frame, the clipboard the app reads, bracketed when the program
  // asked, and the user's OK before more than one line goes.
  if (!keys.takePaste(frameId, process.platform)) throw new LayerError("only a paste the app saw in this frame reaches a terminal");
  const text = await clipboard.readText();
  if (text === "") return;
  const paste = preparePaste(text, pasteModes.bracketed(terminalId));
  if (paste.needsOk && !(await okToPaste(windowId, paste.lines))) {
    log("terminal: a paste of several lines was turned down");
    return;
  }
  await layerLinks.hand(pluginId, "terminal.write", { terminalId, data: paste.data, paste: true });
}

/** Asks before a paste of more than one line goes to a terminal (a headless run answers with MOSS_TEST_PASTE_OK). */
async function okToPaste(windowId: number, lines: number): Promise<boolean> {
  if (preview) return false;
  if (headless) return process.env.MOSS_TEST_PASTE_OK === "1";
  const t = (key: string, params?: Record<string, string | number>) => translate(runtime.coreStrings(), `moss.core.${key}`, params);
  const win = BrowserWindow.fromId(windowId);
  const options = { type: "question" as const, message: t("terminal.paste-title", { count: lines }), detail: t("terminal.paste-detail"), buttons: [t("terminal.paste"), t("terminal.cancel")], defaultId: 1, cancelId: 1, noLink: true };
  const r = win !== null && !win.isDestroyed() ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
  return r.response === 0;
}

/** Sends counted as the user's: one key press or click per send (the user-send gate). */
const sends = new SendGate(Date.now, new StallWatch({ ownLoad: appOwnLoad(() => app.getAppMetrics()) }));
/** At most a few refusal lines per frame in the app log (a frame that loops on a refused call is not a reason to lose the log), and 30 a minute
 *  for all of one window's frames together (a plugin that makes frame after frame is a new frame each time). */
const refusalLines = new LineLimiter();
// A frame's own document received a trusted pointerdown (the preload, every frame): it names where the window's latest mouse
// press landed, bound to the frame the report came from (never a payload). First report wins; one with no recent press is dropped.
ipcMain.on("moss:press-seen", (event) => {
  const f = event.senderFrame;
  const win = BrowserWindow.fromWebContents(event.sender);
  if (f === null || f.detached || win === null) return;
  const taken = sends.seen(win.id, frameChainOf(f));
  // A test build's one line when a page's trusted pointerdown found no press of the main process's to name its frame for (the
  // press's own mouse-down never came through `before-mouse-event`, or was spent or late): window id only.
  if (!taken && (typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string")) log(`press: a pointerdown was reported in window ${win.id} with no press to take it`);
});
// The person took hold of something in a frame of a window, or in the browser's view over it, or let go: the window's shell moves nothing meanwhile.
// A document that goes meanwhile says no end: it is let go here (held-by.ts).
const heldBy = new HeldBy((window, held) => runtime.rootPartMessage(window, { type: "command", name: "panel-held", args: { held: held ? "yes" : "no" } }));
/** The window these contents stand in: its own page, or a view that lies over it now. */
const windowShowing = (wc: Electron.WebContents) => BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && (w.webContents === wc || w.contentView.children.some((v) => "webContents" in v && v.webContents === wc)));
ipcMain.on(HELD_CHANNEL, (event, held: unknown) => {
  const who = `${event.processId}:${event.frameId}`, frame = event.senderFrame, win = windowShowing(event.sender);
  if (held !== true || frame === null || win === undefined) { heldBy.gone(who); return; }
  const { processId, frameToken, osProcessId } = frame, wc = event.sender;
  heldBy.said(who, win.id, true, () => {
    const now = webFrameMain.fromFrameToken(processId, frameToken);
    // (Electron tells of no subframe's process that ended: the process is asked. It throws when there is none.)
    return now !== null && !now.detached && process.kill(osProcessId, 0) && windowShowing(wc) === win;
  });
});
// The preload's synchronous ask, from a frame's capture-phase keydown: whether that key-down is the window's held key binding's
// (its down or a repeat), which the page must not get. Main's `before-input-event` already ran for that same event.
ipcMain.on("moss:held-key", (event, a: { key?: unknown; code?: unknown }) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  event.returnValue = win !== null && typeof a?.key === "string" && pluginKeys.swallows(win.id, { key: a.key, ...(typeof a.code === "string" ? { code: a.code } : {}) });
});
/** Tracks hidden/minimised/locked/suspended state per UI window so faces and shards draw 0 frames when unseen. */
const windowPause = new WindowPauseTracker();
function pushToFrames(win: BrowserWindow, channel: string, on: boolean): void {
  if (win.isDestroyed()) return;
  for (const f of win.webContents.mainFrame.framesInSubtree) {
    if (!f.detached) f.send(channel, on);
  }
}
ipcMain.on(WINDOW_PAUSED_SYNC_CHANNEL, (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  event.returnValue = win === null ? false : windowPause.isPaused(win.id);
});
const windowDrags = new TitleDrag();
/** Where the main process last saw the cursor over a window, on the screen (from its own mouse events). */
const cursors = new Map<number, { x: number; y: number }>();
function cursorPoint(windowId: number): { x: number; y: number } | undefined {
  return cursors.get(windowId);
}
/** The window moves with the cursor the main process reads itself; a card appearing ends the drag. */
function dragMove(windowId: number, cursor: { x: number; y: number }): void {
  const win = BrowserWindow.fromId(windowId);
  if (win === null || win.isDestroyed()) return windowDrags.forget(windowId);
  // The cursor left the window (past a small lag the window's own move leaves behind): the drag is over.
  const b = win.getBounds();
  const slack = 60;
  if (!Number.isFinite(cursor.x) || !Number.isFinite(cursor.y)) return;
  // (One that stands on the display's edge only slides along it: the cursor may be anywhere over it.)
  const stands = [...surfaces.values()].some((x) => x.stands && x.win === win);
  if (!stands && (cursor.x < b.x - slack || cursor.x > b.x + b.width + slack || cursor.y < b.y - slack || cursor.y > b.y + b.height + slack)) return dragEnd(windowId);
  const to = windowDrags.move(windowId, cursor, sealed.anyPending());
  placeWindow(win, to !== undefined && stands ? slideTo(to, b, screen.getDisplayNearestPoint({ x: Math.round(cursor.x), y: Math.round(cursor.y) }), process.platform) : to);
}
function dragEnd(windowId: number): void {
  const from = windowDrags.end(windowId);
  const win = BrowserWindow.fromId(windowId);
  if (from === undefined || win === null || win.isDestroyed()) return;
  if (process.platform === "linux") setTimeout(() => movedSurface(windowId), 300).unref?.();
  else movedSurface(windowId);
  // X11 moves a window by asking the window manager, which answers a moment later: getPosition at the release still
  // holds the place before the last moves, so on Linux the place is read once the manager has answered.
  const report = () => {
    if (win.isDestroyed()) return;
    const [x, y] = win.getPosition();
    if (x !== from.x || y !== from.y) log(`window: moved by its title area, from (${from.x}, ${from.y}) to (${x}, ${y})`);
    else log(`window: a drag ended with the window where it began (${x}, ${y})`);
  };
  if (process.platform === "linux") setTimeout(report, 300).unref?.();
  else report();
}

/** The person's mouse-downs, by window (the view-frame gate). */
const pointers = new PointerLog();

/** Ruling R9: a core root that stays unresponsive restarts the app into safe mode; so does a window that stays
 *  unresponsive while its documents answer, after a longer window (the smoke run's hang test may shorten it). */
const hangs = new HangWatch((windowId) => {
  log(`window ${windowId} stayed unresponsive: restarting in safe mode`);
  if (args.smoke && process.env.MOSS_SMOKE_NO_RESTART === "1") {
    log("smoke: the restart is left out");
    return;
  }
  void restart(true);
});

/** The processes the app ended because nothing in them answered: what the census says of the parts that were in them. */
const stoppedLayers = new Set<number>();
function stopLayer(pid: number): void {
  log(`layers: stopping a hung layer's process (${pid})`);
  try {
    process.kill(pid, "SIGKILL");
    stoppedLayers.add(pid);
  } catch (err) {
    log(`layers: could not stop process ${pid}: ${why(err)}`);
  }
}

/** The smoke run's test of a part that never answers after its start shortens the wait (unpackaged runs only). */
const smokeSilentMs = args.smoke && !app.isPackaged ? Number(process.env.MOSS_SMOKE_SILENT_MS ?? "0") : 0;

/** Windows whose own page never answered after its start: the app ends its process, and `pageGone` loads it again. */
const silentPages = new Set<number>();
function endPage(windowId: number): void {
  const win = BrowserWindow.fromId(windowId);
  if (win === null || win.isDestroyed()) return;
  silentPages.add(windowId);
  const pid = win.webContents.getOSProcessId();
  if (pid > 0 && pid !== process.pid) stopLayer(pid);
  // One that has no process to end (it never got as far) is loaded again all the same.
  setTimeout(() => { if (silentPages.has(windowId)) void pageGone(win, { reason: "launch-failed", exitCode: 0 }); }, 1_000);
}

/** The process of a window's own page ended: the whole window is empty then. The page is loaded again and its parts with it; one that keeps ending
 *  asks the person first, in a dialog of the system's (there is no page to say it in). */
async function pageGone(win: BrowserWindow, details: { reason: string; exitCode: number }): Promise<void> {
  // Not in the event itself, and never for a window on its way out.
  await new Promise((r) => setTimeout(r, 100));
  if (win.isDestroyed()) return;
  // Whatever comes of this window (also one that is given up on), the process MOSS's parts share is looked at: a page's end can leave it answering nothing.
  void endWedgedParts(runtime, { stop: stopLayer, stopped: stoppedLayers }, log).catch(() => log("layers: could not look at MOSS's parts"));
  const end: PartEnd = silentPages.delete(win.id) ? { why: "silent" } : { why: "ended", exit: { reason: details.reason, code: details.exitCode } };
  if (!runtime.pageEnded(win.id, end)) {
    if (surfaceGaveUp(win.id) || headless || !win.isVisible()) return;
    const t = nativeText(runtime.coreStrings());
    await dialog.showMessageBox(win, { type: "warning", message: t("root.stopped"), buttons: [t("root.reload")], noLink: true });
    if (win.isDestroyed()) return;
  }
  win.webContents.reload();
}

/** A window went unresponsive: which of its documents? Each is pinged; a plugin layer that doesn't answer has its
 *  process killed (the census finds its parts gone: MOSS's own load again, another's place says "This part stopped"),
 *  and only a core root that doesn't answer starts the countdown to a safe-mode restart. */
async function diagnoseHang(win: BrowserWindow): Promise<void> {
  if (win.isDestroyed()) return;
  const docs = runtime.documents().filter((d) => d.windowId === win.id);
  const results = await hangs.check<PingResult & { mount: string; layer: string }>(win.id, docs.map(async (d) => {
    const f = webFrameMain.fromId(d.frame.processId, d.frame.routingId);
    const base = { kind: d.layer === "core" ? "root" as const : "layer" as const, mount: d.mount, layer: d.layer, ...(d.frame.osPid !== undefined ? { osPid: d.frame.osPid } : {}) };
    if (f === undefined || f === null || f.detached) return { ...base, answered: true };
    const answered = await Promise.race([
      f.executeJavaScript("0").then(() => true, () => true),
      new Promise<boolean>((r) => setTimeout(() => r(false), HANG_PING_MS)),
    ]);
    return { ...base, answered };
  }));
  if (results === undefined || win.isDestroyed()) return;
  const verdict = hangVerdict(results, process.pid);
  const silent = results.filter((r) => !r.answered).map((r) => `${r.layer} (${r.mount})`);
  log(`window ${win.id} went unresponsive; not answering: ${silent.length === 0 ? "none" : silent.join(", ")}`);
  for (const pid of verdict.kill) stopLayer(pid);
  if (verdict.restart) hangs.unresponsive(win.id);
  // Every document answers, yet the window doesn't (the GPU process or the compositor, or a hang killing a layer
  // didn't end): it gets the longer window to come back.
  else if (verdict.later) {
    log(`window ${win.id}: every document answers; it has ${Math.round(compositorMs / 1000)} s to come back`);
    hangs.unresponsive(win.id, compositorMs);
  }
}

/** The longer window; the smoke run's test of it shortens it (unpackaged runs only). */
const compositorMs = args.smoke && !app.isPackaged && Number(process.env.MOSS_SMOKE_COMPOSITOR_MS ?? "0") > 0 ? Number(process.env.MOSS_SMOKE_COMPOSITOR_MS) : HANG_COMPOSITOR_MS;

/** Where each native view goes (ruling R8: the place the person used last), as the MOSS Browser's `setView`. */
const views = new ViewFrames((name, target) => {
  // lane HS: with no browser here (the host runs the pages), the panel shows the host's tab (browser/remote-view.ts).
  if (program === "code") remoteViews().setTarget(name, target === undefined ? undefined : { windowId: target.windowId, bounds: target.bounds, scale: textFactorOf(target.windowId) });
  if (browser === undefined) return;
  const win = target === undefined ? null : BrowserWindow.fromId(target.windowId);
  browser.setView(name, win === null || win.isDestroyed() ? undefined : { window: win, bounds: target!.bounds, scale: textFactorOf(win.id) });
});

/** The session each window shows, as its shell said (the notifications' "in front" check). */
const activeSessions = new Map<number, string | null>();

function front(): { focused: boolean; session?: string | null } {
  const w = BrowserWindow.getFocusedWindow();
  if (w === null || w.isDestroyed() || !w.isVisible()) return { focused: false };
  return { focused: true, session: activeSessions.get(w.id) ?? null };
}

/** The seam's: what a press on each notification a headless test run didn't show would do (`notify-click`). */
const heldNotifications = new Map<string, () => void>();
const notifications = new Notifications((req, onClick) => {
  // A headless run shows nothing and plays nothing.
  if (quiet || !Notification.isSupported()) {
    if (typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string") heldNotifications.set(req.id, onClick);
    log(`notify: ${quiet ? "a headless run shows no notification" : "this desktop has no notifications"} (${req.id})`);
    return undefined;
  }
  const n = new Notification({ ...(process.platform === "darwin" ? { id: systemId(req.id) } : {}), title: req.title, ...(req.body !== undefined ? { body: req.body } : {}), ...(req.silent === true ? { silent: true } : {}), ...(process.platform === "linux" && req.urgent === true ? { urgency: "critical" as const } : {}) });
  n.on("click", onClick);
  n.show();
  return n;
}, (session, id) => { void notificationPressed(session, aboutThen.get(id)).catch((err: unknown) => log(`notify: a click opened nothing: ${why(err)}`)); },
  // (One an earlier run of the app showed: the system still knows it by its id.)
  (id) => { if (process.platform === "darwin" && !quiet && Notification.isSupported()) void takeLeft(Notification, (about) => about === id); });
/** What each notification was about when it was shown, by its id: the last 200. */
const aboutThen = new Map<string, Promise<AboutSession | undefined>>();
const sessionNow = async (id: string): Promise<AboutSession | undefined> => {
  try { return (await pair?.client?.request<{ session?: AboutSession }>("session.get", { id }, 5_000))?.session; } catch { return undefined; }
};
function rememberAbout(id: string, session: string | undefined): void {
  aboutThen.delete(id);
  if (session === undefined) return;
  aboutThen.set(id, sessionNow(session));
  if (aboutThen.size > 200) aboutThen.delete(aboutThen.keys().next().value!);
}

/** The person's click on a notification. A session of MOSS Code's opens there (a window of its own comes forward, `openMenuDestination`), a bot's in MOSS; the engine starts
 *  an app that isn't running. What was deleted since, or was never of one session, brings the app forward and leaves it where it was. */
async function notificationPressed(session: string | undefined, then: Promise<AboutSession | undefined> | undefined): Promise<void> {
  const at = clickPlace(session, session === undefined ? undefined : await sessionNow(session), await then, program === "host" ? "moss" : "code");
  log(`notify: a click goes to ${at.program === "moss" ? "MOSS" : "MOSS Code"}${session !== undefined && at.session === undefined ? ", what it was about is gone" : ""}`);
  if (at.program === "code") {
    if (at.session !== undefined) return openFromAnywhere({ session: at.session });
    if (program !== "host") return void (await openMainWindow());
  }
  const client = pair?.client;
  if (client === undefined) throw new Error("not connected");
  if (program === "host") return void (await client.request("host.menu", { action: (at.session !== undefined ? at.program : appThere(at.program, await appsHere())) === "moss" ? "open-moss" : "open-code", ...(at.session !== undefined ? { session: at.session } : {}) }, 60_000));
  const ask = (what: Record<string, unknown>) => client.request<{ opened: boolean }>("app.openIn", { program: "moss", what }, 60_000);
  if (at.bot === undefined || !(await ask({ kind: "bot", bot: at.bot })).opened) await ask({ kind: "window" });
}

/** Web page entries' views (§5.5 "Web pages"), each in its plugin's own session. */
const webViews = new WebViews((windowId) => {
  const w = BrowserWindow.fromId(windowId);
  return w === null || w.isDestroyed() ? undefined : w;
}, log, {
  engine: () => {
    const client = pair.client;
    if (client === undefined || client === null) return undefined;
    return {
      open: (session, callId) => {
        const page = madePageOf(callId);
        return page === undefined ? client.request("mcpApp.open", { session, callId }, 30_000) : readMadePage(page, (p) => client.request("library.read", p, 60_000));
      },
      request: async (session, callId, message, pressed) => (madePageOf(callId) === undefined ? client.request("mcpApp.request", { session, callId, message, pressed }, 90_000) : { messages: [] }),
    };
  },
  dark: () => nativeTheme.shouldUseDarkColors,
  textFactor: textFactorOf,
  tokens: (mount) => runtime?.tokensOf(mount),
  ask: quiet ? undefined : async (windowId, connector, text) => {
    const win = BrowserWindow.fromId(windowId);
    if (!win || win.isDestroyed()) return false;
    const choice = await dialog.showMessageBox(win, {
      type: "question", ...pageQuestionWords(runtime.coreStrings(), connector, text), cancelId: 0, defaultId: 0, noLink: true,
    });
    return choice.response === 1;
  },
  save: quiet ? undefined : async (windowId, name, bytes) => {
    const win = BrowserWindow.fromId(windowId);
    if (!win || win.isDestroyed()) return;
    const choice = await dialog.showSaveDialog(win, pageSaveWords(runtime.coreStrings(), name, bytes));
    return choice.canceled ? undefined : choice.filePath;
  },
  locale: () => app.getLocale(),
  // A page's link goes the way every other address the app is asked to open goes (`show`'s url kind: the headless
  // "would open" line, http and https only). The engine accepted it only inside the person's press in that view.
  openLink: (url) => {
    void show({ kind: "url", url }).catch((err: unknown) => log(`mcp-apps: a link didn't open (${why(err)})`));
  },
});

/** The MOSS Browser in this process (lane L, spec §12.1): made once the app is ready; what it reports goes to the
 *  daemon over the pair. */
function startBrowser(): void {
  const send = (method: string, params: unknown) => {
    const c = pair?.client;
    if (c !== undefined) void c.request(method, params).catch((err) => log(`browser: ${method} failed: ${why(err)}`));
  };
  // The acceptance run's fixture site, by name (a test or acceptance build only: a release build has none of this).
  const testNames = typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string" ? testBrowserNames(process.env.MOSS_TEST_BROWSER_NAMES) : undefined;
  browser = createBrowserHost({
    strings: () => runtime.coreStrings(),
    computer: hostname().replace(/\.local$/, ""),
    headless,
    // The filter's own lines (a connection it closed, a socket table it couldn't read, no route) go to the app's log:
    // they name ports and reasons, never a page or a host, and without them a tab that can't load says nothing of why.
    network: { ...(testNames !== undefined ? { lookup: testNames.lookup, dial: testNames.dial } : {}), log: (line: string) => log(line) },
    report: (events) => send("browser.report", { events }),
    hold: (id, held) => send("browser.hold", { id, held }),
    assets: { preload: join(here, "..", "..", BROWSER_ASSETS.preload.out), html: join(here, "..", "..", BROWSER_ASSETS.html.out) },
    // lane HS: a tab's pictures to the engine (host.tab.frame, one in flight, the newest waiting), for its windows' views.
    // A tab chord pressed in a browser page (its keys don't reach the window's own handler): the panel's row it is.
    tabChord: (chord) => { const w = frontAppWindow(); if (w !== undefined) { if (chord === "escape") runtime.command(w.id, "panel-escape", {}); else tabKey(w, chord, "panel"); } },
    streamData: tabStreamData(tabFrames, (params) => pair?.client?.request("browser.stream.data", params, 10_000) ?? Promise.resolve()),
    streamAssets: { preload: join(here, "..", "..", BROWSER_ASSETS.streamPreload.out), html: join(here, "..", "..", BROWSER_ASSETS.streamHtml.out) },
  });
  void browser.start().catch((err) => log(`browser: start failed: ${why(err)}`));
}

function browserHost(): BrowserHost {
  if (browser === undefined) throw new Error("the browser isn't started");
  return browser;
}

/** Whether the mount the engine's hello brings has been applied: until then this process doesn't know whether it runs the
 *  browser's pages (MOSS Code starts them only once its hello says so), and a tab the engine asks for in that gap waits for
 *  it rather than being refused. */
let helloMountApplied = false;
const helloMountWaiters = new Set<() => void>();

/** The browser, once the hello's mount is applied (at most 20 s): a session's first tab asked for while the app is still
 *  pairing opens when the pages start, as it did when the mount came first. */
async function browserHostMounted(): Promise<BrowserHost> {
  if (browser === undefined && !helloMountApplied && !preview) {
    await new Promise<void>((resolve) => {
      const done = (): void => { clearTimeout(timer); helloMountWaiters.delete(done); resolve(); };
      const timer = setTimeout(done, 20_000);
      helloMountWaiters.add(done);
    });
  }
  return browserHost();
}

/** A talk ends with the window it was opened in, and when this computer goes to sleep: the engine is told, and one without a talk does nothing. */
function endTalks(p: { window: string } | { sleep: true }): void {
  void pair?.client?.request("talk.end", p, 5_000).catch(() => undefined);
}

/** What the app watches in each of its own windows: the input the menu gate counts, hangs (R9), and the native views
 *  placed in it. (The guards come from `web-contents-created`.) */
function watchWindow(win: BrowserWindow): void {
  const id = win.id;
  windowPause.register(id, { shown: headless || win.isVisible(), minimized: win.isMinimized(), push: (paused) => { pushToFrames(win, WINDOW_PAUSED_CHANNEL, paused); for (const s of surfaces.values()) if (s.win === win) clickThrough(s); }, front: win.isFocused(), rest: (resting) => pushToFrames(win, WINDOW_RESTING_CHANNEL, resting) });
  win.on("focus", () => windowPause.setFront(id, true));
  win.on("blur", () => windowPause.setFront(id, false));
  win.on("show", () => windowPause.setShown(id, true));
  win.on("hide", () => { windowPause.setShown(id, false); endTalks({ window: String(id) }); });
  win.on("closed", () => endTalks({ window: String(id) }));
  win.on("minimize", () => windowPause.setMinimized(id, true));
  win.on("restore", () => windowPause.setMinimized(id, false));
  win.webContents.on("did-frame-finish-load", (_ev, _isMain, pid, rid) => {
    const f = webFrameMain.fromId(pid, rid);
    if (f === undefined || f.detached) return;
    f.send(WINDOW_PAUSED_CHANNEL, windowPause.isPaused(id));
    if (windowPause.isResting(id)) f.send(WINDOW_RESTING_CHANNEL, true);
  });
  // MOSS Code Dev wears its own icon on Windows and Linux (docs/moss-brand.md); macOS's is the Dock's, set at ready.
  if (devIcon.window !== undefined) win.setIcon(join(here, "icons", devIcon.window));
  // A part that stopped says why in its layer's console (the SDK's boundary); the app's log keeps the line, so a part that "stopped"
  // is never a bare mystery (the sentence only, capped; nothing else a page logs is kept).
  win.webContents.on("console-message", (event) => {
    const e = event as unknown as { message?: unknown };
    if (typeof e.message === "string" && /^the part .* stopped/.test(e.message)) log(`layers: ${e.message.replace(/\s+/g, " ").slice(0, 300)}`);
    if (typeof e.message === "string" && REPLY_FAILURE.test(e.message)) log(e.message);
  });
  win.webContents.on("before-input-event", (event, input) => {
    if (input.type === "keyUp" && !isBackgroundWindow(id)) {
      // A key's release counts in the frame it comes to, if that is a frame the key went down in.
      const f = win.webContents.focusedFrame;
      sends.release(id, { kind: "key", key: input.key, ...(f !== null && !f.detached ? { frame: `${f.processId}:${f.routingId}` } : {}) });
    }
    if (input.type === "keyDown" || input.type === "rawKeyDown") {
      if (!input.isAutoRepeat && !isBackgroundWindow(id)) void reportDeviceZone(pair?.client, "input");
      menus.input(id);
      copies.input(id);
      // The frames the key went down in (the focused frame and the frames it sits in): a key held down repeats, which is no new press.
      if (isBackgroundWindow(id)) sends.input(id);
      else if (!input.isAutoRepeat) sends.press(id, { kind: "key", key: input.key, frames: frameChainOf(win.webContents.focusedFrame) });
      // The record is per focused frame (the review's S2), the frame the key came to: the part that hands it over
      // idents itself from that same frame. No focused frame records nothing.
      const f = win.webContents.focusedFrame;
      if (f === null || f.detached) return;
      const frameId = `${f.processId}:${f.routingId}`;
      if (isCardKey(input, process.platform === "darwin")) cardKeys.saw(id, frameId);
      let seen = keyFrames.get(id);
      if (seen === undefined) keyFrames.set(id, (seen = new Set()));
      seen.add(frameId);
      keys.saw(frameId, { key: input.key, code: input.code, control: input.control, alt: input.alt, shift: input.shift, meta: input.meta });
    }
  });
  win.webContents.on("before-mouse-event", (_event, mouse) => {
    if (mouse.type === "mouseDown" && !isBackgroundWindow(id)) void reportDeviceZone(pair?.client, "input");
    const at = { x: mouse.globalX ?? 0, y: mouse.globalY ?? 0 };
    if (mouse.type === "mouseUp") {
      // A click sends on its release: the release the main process saw counts as the input too, so a person who holds the
      // button on Send for a while still sends (the press alone covers only the second after it).
      if (mouse.button === undefined || mouse.button === "left") sends.input(id);
      copies.input(id);
      // The release of the press seen (the same button): the press's own frames hold its allowance, whichever frame is focused now.
      if (!isBackgroundWindow(id)) sends.release(id, { kind: "mouse", key: mouse.button ?? "left" });
      return dragEnd(id);
    }
    if (mouse.type === "mouseMove") {
      cursors.set(id, at);
      if (windowDrags.isGoing(id)) dragMove(id, at);
      return;
    }
    if (mouse.type !== "mouseDown") return;
    cursors.set(id, at);
    windowDrags.down(id, { button: mouse.button, x: mouse.x, y: mouse.y, screen: at });
    menus.input(id);
    copies.input(id);
    // A test build's one line per mouse down the main process saw (kind, window id, point only).
    if (typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string") log(`press: a mouse down was recorded in window ${id} at ${Math.round(mouse.x)},${Math.round(mouse.y)}`);
    if (isBackgroundWindow(id)) sends.input(id);
    else {
      // Which frame it landed in is that frame's own report a moment later (the preload's trusted pointerdown, `moss:press-seen`);
      // the release waits for it if it comes first.
      sends.press(id, { kind: "mouse", key: mouse.button ?? "left" });
    }
    pointers.down(id, mouse.x, mouse.y);
    // `x`/`y` are in the coordinates of the frame's widget the press went to (an out-of-process frame's own), so where it was in
    // the window comes from the screen point (`globalX`/`globalY`) less the window's content origin.
    const content = win.getContentBounds();
    const inWin = typeof mouse.globalX === "number" && typeof mouse.globalY === "number" ? { x: mouse.globalX - content.x, y: mouse.globalY - content.y } : { x: mouse.x, y: mouse.y };
    windowDowns.set(id, { ...inWin, at: Date.now() });
    // A press over a sealed button that no sealed page hears is told to press again (sealed-miss.ts); only while a card waits.
    if (sealed.anyPending()) {
      missWatch.down(id, inWin);
      setTimeout(() => void noticeMissedPress(win, id), MISS_BOUND_MS + 30).unref?.();
    }
  });
  win.webContents.on("did-frame-navigate", (_event, _url, _code, _text, _main, frameProcessId, frameRoutingId) => {
    // A frame that navigated is a document of its own from now on (the review's S2): its old record must not serve it.
    keys.forget(`${frameProcessId}:${frameRoutingId}`);
    sends.forgetFrame(`${frameProcessId}:${frameRoutingId}`);
    heldBy.gone(`${frameProcessId}:${frameRoutingId}`);
  });
  win.webContents.on("render-process-gone", (_event, details) => {
    void pageGone(win, details);
    // A renderer gone takes its frames' records with it; its new render starts empty.
    const gone = keyFrames.get(id);
    if (gone !== undefined) {
      for (const frameId of gone) { keys.forget(frameId); sends.forgetFrame(frameId); }
      keyFrames.delete(id);
    }
  });
  win.webContents.on("unresponsive", () => void diagnoseHang(win));
  win.webContents.on("responsive", () => hangs.responsive(id));
  // A drag ends when the window loses focus too, not only on the release (which may go to another window). So does a held key binding.
  win.on("blur", () => {
    dragEnd(id);
    heldKeyLost(id, false);
  });
  win.on("closed", () => {
    windowPause.unregister(id);
    heldKeyLost(id, true);
    menus.forget(id);
    sends.forget(id);
    windowDrags.forget(id);
    cursors.delete(id);
    pointers.forget(id);
    hangs.responsive(id);
    views.dropWindow(id);
    webViews.dropWindow(id);
    activeSessions.delete(id);
    keyFrames.delete(id);
    // The keys' and pastes' record is per frame and expires within a second anyway; the window's gone frames are
    // left to that.
  });
}

/** The menu broker's last step: a native menu at the point, in the window the asking frame is in. A headless run
 *  never shows it: it answers with `MOSS_TEST_MENU_PICK` (the tests), else nothing. */
async function popupMenu(windowId: number, items: MenuItem[], point: { x: number; y: number }): Promise<string | null> {
  const win = BrowserWindow.fromId(windowId);
  if (win === null || win.isDestroyed()) return null;
  const gate = menus.take(windowId);
  if (!gate.ok) {
    log(`menu: refused (${gate.reason})`);
    throw new LayerError(gate.reason);
  }
  try {
    if (headless || !win.isVisible()) {
      log(`menu: ${items.length} item(s) at ${point.x},${point.y} (not shown: headless)`);
      return process.env.MOSS_TEST_MENU_PICK ?? null;
    }
    const picked = await nativeMenu(win, items, point);
    // A pick in the app's own menu is the person's press: "Copy address" is picked long after the click that opened it.
    if (picked !== null) copies.input(windowId);
    return picked;
  } finally {
    menus.done();
  }
}

function nativeMenu(win: BrowserWindow, items: MenuItem[], point: { x: number; y: number }): Promise<string | null> {
  return new Promise((resolve) => {
    let picked: string | null = null;
    const build = (list: MenuItem[]): MenuItemConstructorOptions[] => list.map((it) => (it.type === "separator"
      ? { type: "separator" }
      : {
        label: it.label ?? "",
        enabled: it.enabled !== false,
        ...(it.type === "checkbox" ? { type: "checkbox" as const, checked: it.checked === true } : {}),
        ...(it.submenu !== undefined ? { submenu: build(it.submenu) } : { click: () => (picked = it.id ?? null) }),
      }));
    Menu.buildFromTemplate(build(items)).popup({ window: win, x: point.x, y: point.y, callback: () => setTimeout(() => resolve(picked), 0) });
  });
}

/** Each window's press that its held key binding went down with (the send gate's record of that key down). */
const heldPresses = new Map<number, Hold>();
/** Each window's held-binding calls, in order: a binding's up goes only once its down's call has settled. */
const heldCalls = new Map<number, Promise<unknown>>();

/** A held key binding's down, up or cancel (`commands[].hold`, §5.4) goes to its command: `command.run` with `held`, on the
 *  app's own connection, the one route the core takes a held command from (its handler gets `{ key: <phase> }`). The user's
 *  release (`up`) gives the binding's owner its documents in this window the send allowance of the press (`creditHeld`: one
 *  `user.send`, 30 s); a `cancel` (the window lost the focus or closed, or a stale hold ended) gives nothing. */
function heldKey(windowId: number, step: HoldStep): void {
  const { binding: b, phase } = step;
  if (phase === undefined) return;
  if (phase === "down") {
    const press = sends.newest(windowId);
    if (press !== undefined) heldPresses.set(windowId, press);
    else heldPresses.delete(windowId);
  } else {
    const press = heldPresses.get(windowId);
    heldPresses.delete(windowId);
    if (phase === "up" && press !== undefined) sends.creditHeld(windowId, press, runtime.heldKeyFrames(windowId, b.pluginId));
  }
  log(`keys: ${b.name} ${phase} from its key`);
  const next = (heldCalls.get(windowId) ?? Promise.resolve())
    .then(() => pair.client?.request("command.run", { name: b.name, held: phase }, 30_000))
    .catch((err: unknown) => log(`keys: ${b.name} ${phase} failed: ${why(err)}`));
  heldCalls.set(windowId, next);
}

/** A window that lost the focus or closed ends its held binding with no release of the user's. */
function heldKeyLost(windowId: number, closed: boolean): void {
  const step = pluginKeys.cancel(windowId);
  if (step !== undefined) heldKey(windowId, step);
  if (closed) {
    heldPresses.delete(windowId);
    heldCalls.delete(windowId);
  }
}

/** The app's shortcuts, ahead of every layer (`shortcuts.ts`). */
function shortcut(event: Electron.Event, input: Input, win: BrowserWindow): void {
  const which = appShortcut(input, process.platform);
  if (which === undefined) {
    // The app's own keys won above; a plugin command's default key runs that command as the user (the press is theirs).
    // Not while a sealed card or the key dialog's secret field has the focus: the key goes where the focus is.
    const frame = win.webContents.focusedFrame;
    const mayRun = keysMayRun({ frameUrl: frame === null || frame.detached ? undefined : frame.url, secureOpen: keyTarget !== undefined });
    const press = { type: input.type, key: input.key, code: input.code, control: input.control, meta: input.meta, alt: input.alt, shift: input.shift, isAutoRepeat: input.isAutoRepeat };
    // A held binding (`commands[].hold`) hears its key's down and its release; its repeats and its key's up are kept from the page.
    const held = pluginKeys.hold(win.id, press, mayRun);
    if (held !== undefined) {
      if (held.consume) event.preventDefault();
      heldKey(win.id, held);
      if (held.passOn !== true) return;
    }
    // A test-marked or acceptance build says which up passed a held binding by (the harness reads it).
    if (input.type === "keyUp" && pluginKeys.holding(win.id) !== undefined && (typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string")) {
      log(`keys: an up of ${JSON.stringify(input.key)} (${input.code}; ${[input.control && "ctrl", input.shift && "shift", input.alt && "alt", input.meta && "meta"].filter(Boolean).join("+") || "no modifier"}) is not ${pluginKeys.holding(win.id)}'s`);
    }
    const bound = mayRun ? pluginKeys.binding(press) : undefined;
    // A held binding's chord pressed while another is held is not a press of it.
    const command = bound?.hold === true ? undefined : bound?.name;
    // A test-marked or acceptance build says which chord an unbound press made (the harness reads it); a release never does.
    if (command === undefined && (input.type === "keyDown" || input.type === "rawKeyDown") && (input.meta || input.control) && (typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string")) {
      log(`keys: an unbound ${input.type} made ${pluginKeys.chordOf({ key: input.key, code: input.code, control: input.control, meta: input.meta, alt: input.alt, shift: input.shift }) ?? "no chord"}`);
    }
    // A tab chord no plugin binds: the shell moves or makes a tab (the app's own, like the keys below, ahead of every layer).
    const chord = command === undefined && mayRun ? tabChord(press, process.platform) : undefined;
    if (chord !== undefined && chord !== "close") {
      event.preventDefault();
      tabKey(win, chord);
      return;
    }
    if (command === undefined && mayRun && program === "code" && newSessionPress(press, process.platform)) {
      event.preventDefault();
      runtime.command(win.id, "open-new-session");
      return;
    }
    if (command !== undefined) {
      event.preventDefault();
      log(`keys: ${command} ran from its key`);
      void pair.client?.request("command.run", { name: command }, 30_000).catch((err: unknown) => log(`keys: ${command} failed: ${why(err)}`));
    }
    return;
  }
  event.preventDefault();
  if (which === "quit") void requestQuit("shortcut");
  else if (which === "close-window") {
    // A tab first: the shell closes the one the focus is in; the window closes only when none is left.
    if (closeChordGoes(shellTabCounts.get(win.id)) === "tab") tabKey(win, "close");
    else win.close();
  }
  else runtime.command(win.id, "open-settings");
}

function refreshMenuLanguage(): void {
  setMenu();
  tellIconMenu();
  if (trayState !== undefined) {
    trayState = { ...trayState, strings: runtime.coreStrings() };
    refreshTray();
  }
}

function setMenu(): void {
  if (process.platform !== "darwin") {
    Menu.setApplicationMenu(null);
    return;
  }
  const template: MenuItemConstructorOptions[] = [
    {
      label: identity.productName,
      submenu: [
        { role: "about" },
        { type: "separator" },
        { label: translate(runtime.coreStrings(), "moss.core.menu.settings"), accelerator: "Command+,", click: () => void show({ kind: "settings" }) },
        // The setup guide again, whenever the person wants it (core, like the guide itself).
        { label: translate(runtime.coreStrings(), "moss.core.welcome.menu"), click: () => void openPage("welcome") },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { label: translate(runtime.coreStrings(), "moss.core.menu.quit", { app: identity.productName }), accelerator: "Command+Q", click: () => void requestQuit("menu") },
      ],
    },
    { role: "editMenu" },
    { role: "windowMenu" },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ------------------------------------------------------------------------------------------------
// The smoke run (the UI test): draw the default shell headless, report what it is, then Quit both halves
// ------------------------------------------------------------------------------------------------

function report(facts: Record<string, unknown>): void {
  const line = JSON.stringify(facts);
  const out = process.env.MOSS_SMOKE_OUT;
  if (out !== undefined && out !== "") {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${line}\n`);
  }
  process.stdout.write(`${SMOKE_PREFIX}${line}\n`);
}

async function smoke(): Promise<void> {
  const deadline = Date.now() + Number(process.env.MOSS_SMOKE_DEADLINE_MS ?? "45000");
  const win = await openMainWindow();
  if (win === undefined) return report({ ok: false, reason: "no window" });
  // A sealed run delivers real input into out-of-process frames: CDP input routes through the browser's compositor
  // hit-test, which a hidden window never produces (its views draw nothing to route by) — the press then lands
  // nowhere, or stops a frame early, depending on the platform. Showing the window inactive (never focusing it)
  // starts every frame compositing long before the press, so the router can target the sealed frame. Test-only like
  // the presses themselves; headless otherwise stays hidden, and under CI's virtual display no human screen is
  // touched.
  if ((SMOKE_SEALED_CLICK !== undefined || SMOKE_SEALED_FALLBACK) && ((typeof __MOSS_TEST_BUILD__ === "string" && headless) || sealedInputAllowed({ packaged: app.isPackaged, headless })) && !win.isVisible()) {
    showInvisible(win);
    log(`window: shown invisible while headless (the sealed smoke's input routing: opacity 0, ignores the mouse)`);
    log(`sealed-click: main window shown invisible for input routing`);
  }
  const probe = `(() => ({
    origin: location.origin,
    node: typeof require !== "undefined" || typeof process !== "undefined",
    bridge: typeof window.mossLayer,
    shell: !!document.querySelector(".cl-window"),
    sidebar: !!document.querySelector(".cl-window__sidebar *"),
    conversation: !!document.querySelector(".cl-bot-tab__conversation *"),
    composer: !!document.querySelector(".cl-bot-tab__composer textarea, .cl-bot-tab__composer [contenteditable], .cl-bot-tab__composer iframe"),
    frames: document.querySelectorAll("iframe").length,
    parts: [...document.querySelectorAll("iframe[data-moss-layer]")].map((f) => ({ layer: f.dataset.mossLayer, height: f.clientHeight, told: f.dataset.mossDrawn !== undefined })),
    rendered: !!document.getElementById("moss-root")?.firstElementChild,
    mediaDragOver: document.body?.dataset.mediaDragOver === "accepted",
    accent: getComputedStyle(document.documentElement).getPropertyValue("--moss-color-accent").trim(),
    insetTop: getComputedStyle(document.documentElement).getPropertyValue("--moss-frame-inset-top").trim(),
    sheets: document.querySelectorAll("style[data-moss-sheet]").length,
    themed: getComputedStyle(document.documentElement).textRendering,
    bar: (() => { const w = document.querySelector(".cl-window"), b = w?.querySelector(".cl-window__bar"); return b ? { opaque: w.dataset.opaque === "true", blur: getComputedStyle(b).backdropFilter } : undefined; })(),
    text: (document.body.innerText || "").slice(0, location.protocol === "moss-core:" ? 2000 : 600),
  }))()`;
  type Probe = { mediaDragOver: boolean; origin: string; node: boolean; bridge: string; shell: boolean; sidebar: boolean; conversation: boolean; composer: boolean; frames: number; parts: { layer: string; height: number; told: boolean }[]; rendered: boolean; accent: string; insetTop: string; sheets: number; themed: string; bar?: { opaque: boolean; blur: string }; text: string };
  type Probed = Probe & { url: string; osPid: number };
  const probeWindow = async (w: BrowserWindow): Promise<Probed[]> => {
    const out: Probed[] = [];
    for (const { frame: f } of liveFrames(w.webContents, log)) {
      try {
        // A hung frame never answers: it is left out of this look.
        const facts = await Promise.race([f.executeJavaScript(probe, true) as Promise<Probe>, new Promise<undefined>((r) => setTimeout(() => r(undefined), 1_000))]);
        if (facts !== undefined) out.push({ ...facts, url: f.url.replace(/mount=[0-9a-f]+/, "mount=…"), osPid: f.osProcessId });
      } catch {
        // A frame still loading.
      }
    }
    return out;
  };
  let frames: Probed[] = [];
  let surfaceFacts: { id: string; visible: boolean; bounds: Rect; frames: Probed[] }[] = [];
  let sealedClicked = false;
  type WebFact = { mount: string; url: string; visible: boolean; text: string };
  let webFacts: WebFact[] = [];
  const probeWeb = async (): Promise<WebFact[]> => Promise.all(webViews.list().map(async (v) => {
    const text = await Promise.race([v.contents.executeJavaScript("document.body ? document.body.innerText : ''", true).then((t) => String(t), () => ""), new Promise<string>((r) => setTimeout(() => r(""), 1_000))]);
    // A page's text is readable before its URL is (the commit window): the URL comes a beat later, so wait for it.
    let url = v.url;
    const end = Date.now() + 2_000;
    while (url === "" && Date.now() < end) {
      await new Promise((r) => setTimeout(r, 100));
      url = v.contents.getURL();
    }
    return { mount: v.mount, url, visible: v.visible, text: text.slice(0, 200) };
  }));
  // Texts the run waits for, all of them (`|` between), and mounts it waits for (per kind, "kind:n" each, `,` between):
  // a part's frames are placed a beat after its document draws, so a test that counts mounts waits for its own counts.
  const waitTexts = (process.env.MOSS_SMOKE_WAIT_TEXT ?? "").split("|").filter((t) => t !== "");
  // A surface the run waits to see open and then close again (its id), as a setting turns it off.
  const waitGone = process.env.MOSS_SMOKE_WAIT_SURFACE_GONE;
  let goneSeen = false;
  const waitMounts = Object.fromEntries((process.env.MOSS_SMOKE_WAIT_MOUNTS ?? "").split(",").filter((t) => t.includes(":")).map((t) => [t.slice(0, t.indexOf(":")), Number(t.slice(t.indexOf(":") + 1))])) as Partial<Record<"root" | "frame" | "inline" | "web", number>>;
  let hung = false;
  // The window's own shell stops (`MOSS_SMOKE_STOP`, unpackaged runs only): `ends`, its process ends while words stand in its message box; `silent`, it
  // answers nothing from its start on; `page`, the process of the window's own page ends; `anew`, the window's page loads anew with such words, and the app looks for lost pages all the while. Nothing is
  // pressed after that: the run waits for the shell to be there again by itself. `held-own`, `held-above`, `held-window`: another part holds work that isn't
  // saved, and its own process, the shell's or the window's page's ends: what the bell then says. `surface-<id>`: that surface's page ends four times,
  // and its line in the tray's menu is pressed. `wedged`: the process the window's shell runs in answers nothing and the pill's page ends then.
  const stopHow = app.isPackaged ? undefined : process.env.MOSS_SMOKE_STOP;
  const box = JSON.stringify(".cl-window textarea, .cl-window [contenteditable=true]");
  const unsent = "words that are not sent yet";
  let stoppedShell: { pid: number } | undefined;
  let cameBack: { before: number; after: number; words?: string } | undefined;
  const windowShell = () => {
    const d = runtime.documents().find((x) => x.windowId === win.id && x.layer === "moss");
    return (d === undefined ? undefined : webFrameMain.fromId(d.frame.processId, d.frame.routingId)) ?? undefined;
  };
  if (stopHow === "silent") {
    const atStart = setInterval(() => {
      const f = windowShell();
      if (f === undefined) return;
      clearInterval(atStart);
      stoppedShell = { pid: f.osProcessId };
      void f.executeJavaScript("for (;;) {}").catch(() => undefined);
    }, 50);
  }
  let toldOfLost: string[] | undefined;
  let surfaceBack: boolean | undefined;
  let surfaceEnds = 0, surfacePid = 0;
  let dropPhase: string = "waiting for media";
  let dragTarget: number | undefined;
  // The UI test's user on the core's own pages (unpackaged runs only): a page to open once everything has drawn, and
  // steps in the root, one a turn, each once its element is there (a click, a tick, text typed into a field).
  const smokePage = process.env.MOSS_SMOKE_PAGE;
  let pageOpened = false;
  type Step = { click?: string; check?: string; fill?: string; value?: string };
  const steps: Step[] = !app.isPackaged ? (JSON.parse(process.env.MOSS_SMOKE_ROOT_STEPS ?? "[]") as Step[]) : [];
  while (Date.now() < deadline) {
    frames = await probeWindow(win);
    surfaceFacts = [];
    for (const s of surfaces.values()) if (!s.win.isDestroyed()) surfaceFacts.push({ id: s.id, visible: s.win.isVisible(), bounds: s.win.getBounds(), frames: await probeWindow(s.win) });
    const shell = frames.find((f) => f.origin === "moss-plugin://moss");
    const wanted = Number(process.env.MOSS_SMOKE_LAYERS ?? "0");
    const layers = frames.filter((f) => f.origin.startsWith("moss-plugin://"));
    const others = new Set(layers.filter((f) => f.origin !== "moss-plugin://moss").map((f) => f.origin));
    webFacts = await probeWeb();
    const texts = [...[...frames, ...surfaceFacts.flatMap((x) => x.frames)].map((f) => f.text), ...webFacts.map((w) => w.text)];
    // `MOSS_SMOKE_WAIT_PARTS=1`: until each plugin's frame has told its height too (the shell's own fills the window and tells none); `tall`: and stands at one.
    const parts = process.env.MOSS_SMOKE_WAIT_PARTS;
    // A look counts only with the window's own document in it: one that didn't answer in time is left out of `frames`, and the facts below are the last look's.
    const drawn = frames.some((f) => f.origin === "moss-core://app")
      && (parts === undefined || frames.every((f) => f.parts.every((p) => p.layer === "moss" || (p.told && (parts !== "tall" || p.height > 0))))) && shell?.shell === true && shell.composer && others.size >= wanted && layers.every((f) => f.rendered);
    // The compositor case (`MOSS_SMOKE_UNRESPONSIVE=1`): the main window is said to be unresponsive while every
    // document in it answers.
    if (drawn && !hung && process.env.MOSS_SMOKE_UNRESPONSIVE === "1") {
      hung = true;
      win.webContents.emit("unresponsive");
    }
    if (stopHow?.startsWith("held-") === true && drawn) {
      if (stoppedShell === undefined) {
        const d = runtime.documents().find((x) => x.windowId === win.id && x.layer === "fixture-composer");
        const f = d === undefined ? undefined : webFrameMain.fromId(d.frame.processId, d.frame.routingId);
        await f?.executeJavaScript("window.mossLayer.holdAwake(true)").catch(() => undefined);
        const pid = stopHow === "held-own" ? f?.osProcessId : stopHow === "held-above" ? windowShell()?.osProcessId : win.webContents.getOSProcessId();
        if (pid !== undefined && runtime.heldTitles().length > 0) {
          stoppedShell = { pid };
          process.kill(pid, "SIGKILL");
          await new Promise((r) => setTimeout(r, 1_000));
        }
      } else if (runtime.documents().some((x) => x.windowId === win.id && x.layer === "fixture-composer")) {
        const said = await win.webContents.mainFrame.executeJavaScript("(() => { const b = document.querySelector('.moss-notices__pill'); if (b && b.getAttribute('aria-expanded') !== 'true') b.click(); return [...document.querySelectorAll('.moss-notices__item .moss-notices__text')].map((x) => x.textContent); })()").catch(() => []) as string[];
        if (said.length > 0) toldOfLost = said;
      }
      if (toldOfLost === undefined) { await new Promise((r) => setTimeout(r, 200)); continue; }
    } else if (stopHow?.startsWith("surface-") === true && drawn && surfaceBack !== true) {
      const part = [...surfaces.values()].find((x) => x.id === stopHow.slice("surface-".length));
      const page = part === undefined ? undefined : runtime.documents().find((x) => x.windowId === part.win.id && x.layer === "core")?.frame.osPid;
      if (surfaceEnds < 4 && page !== undefined && page !== surfacePid) {
        surfacePid = page;
        surfaceEnds++;
        process.kill(page, "SIGKILL");
      } else if (surfaceEnds === 4 && surfaceBack === undefined) {
        await new Promise((r) => setTimeout(r, 2_000));
        // It is not there by itself any more.
        surfaceBack = false;
        const line = trayLines().find((l) => l.hidden === true && (l.ref === part?.ref || l.ref === trayToggleOf(part?.ref ?? "")?.ref));
        if (line !== undefined) runTrayLine(line.ref);
      } else if (surfaceBack === false && page !== undefined && page !== surfacePid && runtime.documents().some((x) => x.windowId === part?.win.id && x.layer === "moss")) surfaceBack = true;
      if (surfaceBack !== true) { await new Promise((r) => setTimeout(r, 200)); continue; }
    } else if (stopHow === "wedged" && drawn && stoppedShell === undefined) {
      const f = windowShell();
      const pill = [...surfaces.values()].find((x) => x.id === "pill");
      if (f !== undefined && pill !== undefined && runtime.documents().some((x) => x.windowId === pill.win.id && x.layer === "moss")) {
        await f.executeJavaScript("window.__mossSmokeFirst = true").catch(() => undefined);
        stoppedShell = { pid: f.osProcessId };
        void f.executeJavaScript("for (;;) {}").catch(() => undefined);
        await new Promise((r) => setTimeout(r, 500));
        process.kill(pill.win.webContents.getOSProcessId(), "SIGKILL");
        continue;
      }
    } else if (stopHow !== undefined && stopHow !== "silent" && drawn && stoppedShell === undefined) {
      const f = windowShell();
      const typed = await f?.executeJavaScript(`(() => { const e = document.querySelector(${box}); if (!e) return false; if ("value" in e) Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(e, ${JSON.stringify(unsent)}); else e.textContent = ${JSON.stringify(unsent)}; e.dispatchEvent(new Event("input", { bubbles: true })); return window.__mossSmokeFirst = true; })()`).catch(() => false);
      if (typed === true && f !== undefined) {
        // A moment for the box to take them, as between a person's last key and what happens next.
        await new Promise((r) => setTimeout(r, 1_000));
        stoppedShell = { pid: f.osProcessId };
        if (stopHow === "ends") process.kill(f.osProcessId, "SIGKILL");
        else if (stopHow === "page") process.kill(win.webContents.getOSProcessId(), "SIGKILL");
        else {
          win.webContents.reload();
          for (const until = Date.now() + 1_500; Date.now() < until; await new Promise((r) => setTimeout(r, 5))) app.emit("render-process-gone");
        }
        continue;
      }
    }
    if (stoppedShell !== undefined && cameBack === undefined && drawn) {
      const now = await windowShell()?.executeJavaScript(`(() => { const e = document.querySelector(${box}); return { first: window.__mossSmokeFirst === true, words: e ? (e.value ?? e.textContent) : null, }; })()`).catch(() => undefined) as { first: boolean; words: string | null } | undefined;
      const words = now?.words ?? undefined;
      if (now?.first === false && (stopHow === "silent" || stopHow === "wedged" ? shell.osPid !== stoppedShell.pid : words === unsent)) cameBack = { before: stoppedShell.pid, after: shell.osPid, ...(words !== undefined ? { words } : {}) };
    }
    if (stopHow !== undefined && cameBack === undefined && toldOfLost === undefined && surfaceBack !== true) { await new Promise((r) => setTimeout(r, 200)); continue; }
    // Every layer's part has drawn, as many other layers as the run expects are there, and any text it waits for.
    // A sealed run (E-M3) breaks once its click landed, even if the shell's composer never draws: the click needs
    // only the fixture layer's sealed frames laid out, not the shell.
    const sealedWait = SMOKE_SEALED_CLICK !== undefined || SMOKE_SEALED_FALLBACK;
    if (sealedWait && sealedClicked) break;
    if (waitGone !== undefined && surfaceFacts.some((x) => x.id === waitGone)) goneSeen = true;
    if (drawn && (waitGone === undefined || (goneSeen && !surfaceFacts.some((x) => x.id === waitGone))) && waitTexts.every((w) => texts.some((t) => t.includes(w))) && Object.entries(waitMounts).every(([k, v]) => Number((runtime.stats() as Record<string, unknown>)[k] ?? 0) >= v) && (!sealedWait || sealedClicked)) break;
    // The hang test (`MOSS_SMOKE_HANG=<surface>`): once everything has drawn and the named surface's own layer has
    // rendered (its frames aren't in the main window's, so `drawn` doesn't wait for it), the surface's layer is made
    // to hang (its own mouse-down handler never returns), then the window is told it went unresponsive. Chromium says
    // so only after its hang timeout with input waiting for that frame, and input doesn't reach a hidden window's
    // out-of-process frames, so the test raises the event itself; everything after it is the app's own path.
    const hangOn = process.env.MOSS_SMOKE_HANG;
    const target = hangOn === undefined ? undefined : [...surfaces.values()].find((x) => x.id === hangOn)?.win;
    const targetFact = hangOn === undefined ? undefined : surfaceFacts.find((x) => x.id === hangOn);
    const targetLayer = targetFact?.frames.find((f) => f.url.startsWith("moss-plugin://"));
    if (drawn && !hung && target !== undefined && !target.isDestroyed() && targetLayer !== undefined && targetLayer.rendered) {
      const layer = liveFrames(target.webContents, log).find((f) => f.url.startsWith("moss-plugin://"))?.frame;
      if (layer !== undefined) {
        hung = true;
        void layer.executeJavaScript("document.querySelector('[data-fixture=spin]')?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))", true).catch(() => undefined);
        setTimeout(() => {
          if (!target.isDestroyed()) target.webContents.emit("unresponsive");
        }, 500);
      }
    }
    if (drawn && smokePage !== undefined && !pageOpened && (smokePage === "welcome" || smokePage === "plugins")) {
      pageOpened = true;
      void openPage(smokePage);
    }
    if (drawn && steps.length > 0) {
      const step = steps[0]!;
      const sel = JSON.stringify(step.click ?? step.check ?? step.fill ?? "");
      const js = step.fill !== undefined
        ? `(() => { const e = document.querySelector(${sel}); if (!e || e.disabled) return false; e.value = ${JSON.stringify(step.value ?? "")}; e.dispatchEvent(new Event("input", { bubbles: true })); return true; })()`
        : step.check !== undefined
          ? `(() => { const e = document.querySelector(${sel}); if (!e) return false; e.checked = true; e.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`
          : `(() => { const e = document.querySelector(${sel}); if (!e || e.disabled) return false; e.click(); return true; })()`;
      const done = await win.webContents.mainFrame.executeJavaScript(js, true).catch(() => false);
      if (done === true) steps.shift();
    }
    // The sealed UI test's click: click the named sealed frame's button so its answer rides `card.answer` to the
    // fake daemon (unpackaged runs only). Driven with `webContents.sendInputEvent` at the button's real coordinates,
    // which produces trusted events (no `trust` knob in production). The sealed iframe sits inside the plugin's layer
    // frame, not the root document, so offsets are summed up through each frame. Gated on the sealed frames
    // themselves, not the shell's composer (which a sealed run never needs).
    if (!sealedClicked) {
      const spec = SMOKE_SEALED_CLICK;
      if (spec !== undefined) {
        try {
          const {
            cardId, element, cover, opacity, doubleClick, coverLead, parentCoverLead, pulse, classicBars, missFirst,
          } = JSON.parse(spec) as {
            cardId?: string; element?: string; cover?: boolean; opacity?: number; doubleClick?: boolean; coverLead?: number; parentCoverLead?: number; pulse?: number;
            /** Classic scroll bars on the sealed page's own document (macOS "Show scroll bars: Always"): space-taking bars wherever it can scroll. */
            classicBars?: boolean;
            /** The first press goes to the document that embeds the sealed frame (its iframe takes no pointer for it), as Chromium
             *  sometimes delivers one under load: the card must say "press again", and the next press lands. */
            missFirst?: boolean;
          };
          // The sealed frame of this card as it is now: a redraw can hide and show its iframe, replace or reload it, so the
          // steps that depend on it look again instead of holding the one found first.
          const findSealedFrame = (): Electron.WebFrameMain | undefined => liveFrames(win.webContents, log).find((f) =>
            f.url.startsWith("moss-sealed://") &&
            (cardId === undefined || f.url.includes(cardId)) &&
            (element === undefined || f.url.includes(element) || (element !== undefined && f.url.includes(encodeURIComponent(element)))))?.frame;
          const firstFrame = findSealedFrame();
          if (firstFrame !== undefined) {
            let frame: Electron.WebFrameMain = firstFrame;
            // URLs carry single-use tokens (?token=, ?mount=): the logs keep origin and path only, never the token.
            log(`sealed-click: frame found ${frame.url.split("?")[0]!.slice(0, 80)}`);
            // Classic bars: a style in the sealed document (idempotent), read back; `inject: false` only reads. A rejection says why.
            const barsIn = async (f: Electron.WebFrameMain, inject: boolean): Promise<{ held: boolean; client: string; why: string }> => {
              try {
                const r = await f.executeJavaScript(`(() => { let s = document.getElementById("__classicBars"); if (!s && ${inject ? "true" : "false"}) { s = document.createElement("style"); s.id = "__classicBars"; s.textContent = "::-webkit-scrollbar { width: 15px; height: 15px; background: #888 } ::-webkit-scrollbar-thumb { background: #444 }"; document.head.append(s); } const d = document.documentElement; return { held: !!s && s.isConnected, client: d.clientWidth + "x" + d.clientHeight + " of " + innerWidth + "x" + innerHeight }; })()`, true) as { held?: unknown; client?: unknown } | null;
                const held = r !== null && typeof r === "object" && r.held === true;
                return { held, client: String(r?.client ?? ""), why: held ? "" : "the style is not in the document" };
              } catch (e) {
                return { held: false, client: "", why: String((e as { message?: unknown } | null)?.message ?? e).split("\n")[0]!.slice(0, 160) };
              }
            };
            if (classicBars === true) {
              // Set on the frame that is there and read back; a frame replaced or reloaded meanwhile is looked for again.
              const barsEnd = Date.now() + 15_000;
              for (let tries = 1; ; tries++) {
                const r = await barsIn(frame, true);
                if (r.held) { log(`sealed-click: classic scroll bars on the sealed page (client ${r.client})`); break; }
                const now = findSealedFrame();
                log(`sealed-click: classic scroll bars couldn't be set (try ${tries}: ${r.why}; ${now === undefined ? "no sealed frame now" : now === frame ? "the same frame" : "another frame than the one first found"})`);
                if (Date.now() >= barsEnd) break;
                await new Promise((res) => setTimeout(res, 100));
                frame = findSealedFrame() ?? frame;
              }
            }
            // Optionally cover the button or dim it, to test that covered / semi-transparent presses don't answer.
            // The covered run's own fact: whether the button had been reported visible BEFORE the cover went on (the page's last
            // verdict), so the press below waits for the verdict to flip, never for a delay.
            let coverToken: string | null = null;
            try { coverToken = new URL(frame.url).searchParams.get("token"); } catch { coverToken = null; }
            const visibleBeforeCover = cover === true && coverToken !== null && sealed.isTokenVisible(coverToken);
            const coverAt = Date.now();
            if (cover === true) {
              // Once the page has its button (a frame found before it is parsed has none yet): said, so a cover that never went on shows.
              const put = await frame.executeJavaScript(`new Promise((res) => {
                const end = Date.now() + 5000;
                const go = () => {
                  const b = document.querySelector('.seal-button');
                  if (!b) { if (Date.now() < end) setTimeout(go, 50); else res(false); return; }
                  const c = document.createElement('div');
                  c.style.position = 'absolute';
                  c.style.inset = '0';
                  c.style.zIndex = '9999';
                  b.parentElement?.insertBefore(c, b);
                  res(true);
                };
                go();
              })`, true).catch(() => false);
              log(`sealed-click: cover put over the button: ${put === true}`);
            }
            // The dim, set on the page's button and read back (computed): a frame found before its button is parsed, or replaced or reloaded
            // meanwhile, is looked for again, so the press below is never made on a page that was never dimmed (run 44297022845: the dim
            // was set before the button existed, silently, and an undimmed button's press was answered).
            const dimIn = async (f: Electron.WebFrameMain): Promise<{ held: boolean; why: string }> => {
              try {
                const r = await f.executeJavaScript(`(() => { const b = document.querySelector('.seal-button'); if (!b) return "no button yet"; b.style.opacity = ${JSON.stringify(String(Number(opacity)))}; return getComputedStyle(b).opacity === ${JSON.stringify(String(Number(opacity)))} ? "held" : "not held: " + getComputedStyle(b).opacity; })()`, true) as unknown;
                return { held: r === "held", why: String(r) };
              } catch (e) {
                return { held: false, why: String((e as { message?: unknown } | null)?.message ?? e).split("\n")[0]!.slice(0, 160) };
              }
            };
            const visibleBeforeDim = opacity !== undefined && coverToken !== null && sealed.isTokenVisible(coverToken);
            if (opacity !== undefined) {
              const dimEnd = Date.now() + 15_000;
              for (let tries = 1; ; tries++) {
                const r = await dimIn(frame);
                if (r.held) { log(`sealed-click: dimmed the button to opacity ${Number(opacity)} (read back; try ${tries})`); break; }
                if (Date.now() >= dimEnd) { log(`sealed-click: the button couldn't be dimmed (${r.why})`); break; }
                await new Promise((res) => setTimeout(res, 100));
                frame = findSealedFrame() ?? frame;
              }
              // A verdict the page gave before the dim stands until its next reading: the press waits for the dim's own (never a delay).
              if (visibleBeforeDim && coverToken !== null) {
                const stop = Date.now() + 10_000;
                while (sealed.isTokenVisible(coverToken) && Date.now() < stop) await new Promise((r) => setTimeout(r, 50));
                log(`sealed-click: dim verdict ${sealed.isTokenVisible(coverToken) ? "never flipped" : "not visible"} after ${Date.now() - coverAt} ms (was visible before the dim)`);
              }
            }
            // Let the layout settle, then wait for the button's own visibility verdict (its IOv2 report through the
            // sealed-visible channel) before the press: on a slow runner the first verdict lands after any fixed
            // sleep, and the page refuses presses it hasn't seen yet (its 500 ms visible gate starts at the verdict,
            // so a seen verdict waits out a further beat). Caps at ~10 s; a button that never reports (covered,
            // dimmed) still gets its press on timeout, which the page refuses.
            if (cover === true && coverToken !== null) {
              // A button the page had already reported visible keeps that verdict until its next IOv2 report: the press waits for the report
              // that the cover hides it (the app's own record of what covers a sealed card), up to 10 s, and says how long it took.
              if (visibleBeforeCover) {
                const stop = Date.now() + 10_000;
                while (sealed.isTokenVisible(coverToken) && Date.now() < stop) await new Promise((r) => setTimeout(r, 50));
                log(`sealed-click: cover verdict ${sealed.isTokenVisible(coverToken) ? "never flipped" : "not visible"} after ${Date.now() - coverAt} ms (was visible before the cover)`);
              } else {
                log(`sealed-click: cover verdict never visible (not reported visible before the cover)`);
              }
            }
            await new Promise((r) => setTimeout(r, 800));
            let seenToken: string | null = null;
            try {
              seenToken = new URL(frame.url).searchParams.get("token");
            } catch {
              seenToken = null;
            }
            let seen = false;
            if (seenToken !== null) {
              // A loaded runner can hold the first verdict back for longer than 10 s; only a button the run covers or dims is expected never to report.
              const end = Date.now() + (cover === true || opacity !== undefined ? 10_000 : 30_000);
              while (!seen && Date.now() < end) {
                if (sealed.isTokenVisible(seenToken)) seen = true;
                else await new Promise((r) => setTimeout(r, 250));
              }
            }
            log(`sealed-click: button visibility seen=${seen}`);
            if (seen) await new Promise((r) => setTimeout(r, 750));
            const buttonRaw = await frame.executeJavaScript(
              `(() => { const b = document.querySelector('.seal-button'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`, true).catch(() => null) as { x: number; y: number; width: number; height: number } | null;
            const buttonRect = buttonRaw !== null && typeof buttonRaw === "object" && typeof (buttonRaw as { x?: unknown }).x === "number" ? buttonRaw as { x: number; y: number; width: number; height: number } : null;
            // Sum the iframe offsets from the sealed frame up to the main frame: the sealed iframe lives in the
            // plugin's layer document, which itself lives in the root document.
            let offsetX = 0;
            let offsetY = 0;
            let chainOk = true;
            // Build the chain from the live frame tree: sealed frame, then each parent up to the main frame.
            let cursor: { parent: unknown } | null | undefined = frame as unknown as { parent: unknown } | null;
            const ordered: Electron.WebFrameMain[] = [frame];
            while (cursor !== null && cursor !== undefined && (cursor as { parent?: unknown }).parent !== null && (cursor as { parent?: unknown }).parent !== undefined) {
              const parent = (cursor as { parent: Electron.WebFrameMain }).parent;
              if ((parent as unknown as { detached?: boolean }).detached === true) break;
              ordered.push(parent);
              if (parent === win.webContents.mainFrame) break;
              cursor = parent as unknown as { parent: unknown } | null;
              if (ordered.length > 8) break;
            }
            ordered.reverse();
            for (let i = 0; i + 1 < ordered.length; i++) {
              const parent = ordered[i]!;
              const child = ordered[i + 1]!;
              const childUrl: string = child.url;
              let token = childUrl;
              try { token = new URL(childUrl).searchParams.get("token") ?? childUrl; } catch { /* use full url */ }
              const base = (() => { try { return new URL(childUrl).origin + new URL(childUrl).pathname; } catch { return childUrl.split("?")[0] ?? childUrl; } })();
              const probe = `(() => {
                const want = ${JSON.stringify(token)};
                const baseWant = ${JSON.stringify(base)};
                const frames = [...document.querySelectorAll('iframe')];
                const all = frames.map((f) => ({ src: f.src.split("?")[0].slice(0, 80), x: Math.round(f.getBoundingClientRect().x), y: Math.round(f.getBoundingClientRect().y) }));
                let el = frames.find((f) => f.src.includes(want));
                if (!el && baseWant !== "") el = frames.find((f) => f.src.includes(baseWant));
                if (!el) return { found: null, all };
                const r = el.getBoundingClientRect();
                return { found: { x: r.x, y: r.y }, all };
              })()`;
              const rectRaw = await parent.executeJavaScript(probe, true).catch(() => null) as { found: { x: number; y: number } | null; all?: unknown } | null;
              if (rectRaw !== null && typeof rectRaw === "object" && Array.isArray((rectRaw as { all?: unknown }).all)) log(`sealed-click: iframes in parent: ${JSON.stringify((rectRaw as { all?: unknown }).all).slice(0, 500)}`);
              if (rectRaw === null || typeof rectRaw !== "object" || (rectRaw as { found?: unknown }).found === null || typeof (rectRaw as { found?: { x?: unknown } | null }).found !== "object" || typeof ((rectRaw as { found: { x?: unknown } }).found as { x?: unknown }).x !== "number") { chainOk = false; break; }
              const rect = (rectRaw as { found: { x: number; y: number } }).found;
              offsetX += rect.x;
              offsetY += rect.y;
            }
            if (!chainOk) log(`sealed-click: no offset chain for ${frame.url.split("?")[0]!.slice(0, 80)}`);
            // Report how the label renders, so the markup case proves text, not HTML (check 3).
            const labelRaw = await frame.executeJavaScript(
              `(() => { const s = document.querySelector('.seal-button .label'); if (!s) return null; return { html: s.innerHTML.slice(0, 200), hasBold: s.querySelector('b') !== null, sealed: typeof window.mossSealed, btn: typeof document.querySelector('.seal-button') }; })()`, true).catch(() => null) as { html: string; hasBold: boolean } | null;
            if (labelRaw !== null && typeof labelRaw === "object") log(`sealed-click: label html=${String((labelRaw as { html?: unknown }).html ?? "")} hasBold=${String((labelRaw as { hasBold?: unknown }).hasBold ?? "")} sealed=${String((labelRaw as { sealed?: unknown }).sealed ?? "")}`);
            if (buttonRect !== null && chainOk) {
              if (buttonRect.width <= 0 || buttonRect.height <= 0) {
                log(`sealed-click: button has no size yet, retrying`);
              } else {
              const centerX = Math.round(offsetX + buttonRect.x + buttonRect.width / 2);
              const centerY = Math.round(offsetY + buttonRect.y + buttonRect.height / 2);
              log(`sealed-click: button rect=${buttonRect.x},${buttonRect.y} ${buttonRect.width}x${buttonRect.height} offset=${offsetX},${offsetY}`);
              log(`sealed-click: press sent at ${centerX},${centerY}`);
              if (opacity !== undefined) {
                // The page the press goes to is still dimmed: read now, on the frame as it is now.
                const now = findSealedFrame() ?? frame;
                const r = await now.executeJavaScript(`(() => { const b = document.querySelector('.seal-button'); return b ? getComputedStyle(b).opacity : "no button"; })()`, true).catch(() => "unread");
                log(`sealed-click: the button's opacity at the press: ${String(r)}${now === frame ? "" : " (another frame than the one dimmed)"}`);
              }
              const hit = await win.webContents.executeJavaScript(
                `(() => { const els = document.elementsFromPoint(${Math.round(centerX)}, ${Math.round(centerY)}); return JSON.stringify(els.slice(0, 5).map((el) => { const tag = el.tagName; const src = el.tagName === "IFRAME" ? el.src.split("?")[0].slice(0, 60) : (el.className !== undefined ? String(el.className).slice(0, 40) : null); const r = el.getBoundingClientRect(); const pe = getComputedStyle(el).pointerEvents; return { tag, src, x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), pe }; })); })()`, true).catch(() => null) as string | null;
              log(`sealed-click: root hit-test: ${String(hit ?? "failed").slice(0, 600)}`);
              const mossFrame = liveFrames(win.webContents, log).find((f) => f.url.startsWith("moss-plugin://moss/"))?.frame;
              if (mossFrame !== undefined) {
                const mossHit = await mossFrame.executeJavaScript(
                  `(() => { const els = document.elementsFromPoint(${Math.round(centerX)}, ${Math.round(centerY)}); return JSON.stringify(els.slice(0, 4).map((el) => ({ tag: el.tagName, src: el.tagName === "IFRAME" ? el.src.split("?")[0].slice(0, 60) : null }))); })()`, true).catch(() => null) as string | null;
                log(`sealed-click: moss hit-test: ${String(mossHit ?? "failed").slice(0, 400)}`);
                await mossFrame.executeJavaScript(`(() => { window.__mossPresses = []; document.addEventListener('pointerdown', (e) => window.__mossPresses.push([e.clientX, e.clientY, e.isTrusted]), true); })()`, true).catch(() => null);
                const mossPe = await mossFrame.executeJavaScript(`(() => { const f = document.querySelector('iframe'); return f ? getComputedStyle(f).pointerEvents : "no-iframe"; })()`, true).catch(() => null) as string | null;
                log(`sealed-click: moss iframe pointer-events: ${String(mossPe ?? "failed")}`);
              }
              await frame.executeJavaScript(`(() => { window.__sealedPresses = []; document.addEventListener('pointerdown', (e) => window.__sealedPresses.push([e.clientX, e.clientY, e.isTrusted]), true); })()`, true).catch(() => null);
              await win.webContents.executeJavaScript(`(() => { window.__rootPresses = []; document.addEventListener('pointerdown', (e) => window.__rootPresses.push([e.clientX, e.clientY, e.isTrusted]), true); })()`, true).catch(() => null);
              // Drive the press over CDP input (unpackaged smoke only): sendInputEvent's mouse path does not reach
              // out-of-process sealed iframes in this Electron, while CDP-dispatched input is still trusted. Test-only
              // on every axis (B1): a packaged app never attaches the debugger, whatever env vars it started with.
              const inputAllowed = (typeof __MOSS_TEST_BUILD__ === "string" && headless) || sealedInputAllowed({ packaged: app.isPackaged, headless });
              let cdp = false;
              if (inputAllowed) {
                try {
                  if (!win.webContents.debugger.isAttached()) win.webContents.debugger.attach("1.1");
                  cdp = win.webContents.debugger.isAttached();
                } catch { /* fall back to sendInputEvent */ }
              }
              const dispatchRaw = !inputAllowed
                ? async (_kind: "mouseMoved" | "mousePressed" | "mouseReleased") => { /* refused: test input stays in test runs */ }
                : cdp
                  ? async (kind: "mouseMoved" | "mousePressed" | "mouseReleased") => { await win.webContents.debugger.sendCommand("Input.dispatchMouseEvent", { type: kind, x: centerX, y: centerY, ...(kind === "mouseMoved" ? {} : { button: "left", clickCount: 1 }) }).catch(() => undefined); }
                  : async (kind: "mouseMoved" | "mousePressed" | "mouseReleased") => { void win.webContents.sendInputEvent({ type: kind === "mouseMoved" ? "mouseMove" : kind === "mousePressed" ? "mouseDown" : "mouseUp", x: centerX, y: centerY, ...(kind === "mouseMoved" ? {} : { button: "left" as const }) }); };
              // CDP-dispatched input does not pass `before-mouse-event`, where a person's click makes main learn its point (press-point.ts): this
              // test input says so itself, in main, with the coordinates it is about to press (never a page's word), as that handler would.
              const dispatch = async (kind: "mouseMoved" | "mousePressed" | "mouseReleased") => {
                if (kind === "mousePressed" && inputAllowed) windowDowns.set(win.id, { x: centerX, y: centerY, at: Date.now() });
                await dispatchRaw(kind);
              };
              log(`sealed-click: input via ${!inputAllowed ? "refused" : cdp ? "cdp" : "sendInputEvent"}`);
              await dispatch("mouseMoved");
              if (missFirst === true && frame.parent !== null) {
                // The embedding document takes this one press (the sealed iframe ignores the pointer for it).
                const parentOf = frame.parent;
                const setPe = (v: string) => parentOf.executeJavaScript(`(() => { const f = [...document.querySelectorAll("iframe")].find((x) => x.src.includes(${JSON.stringify(new URL(frame.url).searchParams.get("token") ?? "")})); if (f) f.style.pointerEvents = ${JSON.stringify(v)}; return !!f; })()`, true).catch(() => false);
                log(`sealed-click: missed press set up ${String(await setPe("none"))}`);
                // Its hit-test data follows the next frames the compositor draws.
                await new Promise((r) => setTimeout(r, 300));
                await dispatch("mousePressed");
                await dispatch("mouseReleased");
                await new Promise((r) => setTimeout(r, 1000));
                const said = await frame.executeJavaScript(`(() => { const s = document.querySelector(".state"); return s ? s.textContent : null; })()`, true).catch(() => null);
                log(`sealed-click: after the missed press state=${String(said ?? "")}`);
                await setPe("");
                // The notice's own time passes before the real press (1.8 s), so the page reads the next press afresh.
                await new Promise((r) => setTimeout(r, 1900));
                await dispatch("mouseMoved");
              }
              await new Promise((r) => setTimeout(r, 120));
              if (typeof pulse === "number") {
                // The "press again" pulse of an earlier refused press is running (its animation started `pulse` ms ago): the press must still land.
                await frame.executeJavaScript(`(() => { const b = document.querySelector('.seal-button'); if (b) b.dataset.again = 'yes'; return new Promise((r) => { requestAnimationFrame(() => requestAnimationFrame(() => r(true))); setTimeout(() => r(false), 1500); }); })()`, true).catch(() => undefined);
                await new Promise((r) => setTimeout(r, Math.max(0, Math.min(1500, pulse))));
                log(`sealed-click: press ${Math.round(pulse)} ms into the pulse`);
              }
              if (typeof parentCoverLead === "number") {
                // The cover an embedder would draw: a click-through, see-through element in the window's own (root) document over the sealed
                // iframe, `parentCoverLead` ms before the press. The page's own document holds nothing of it.
                const left = Math.round(offsetX + buttonRect.x);
                const top = Math.round(offsetY + buttonRect.y);
                // Lead 0: the cover is sent and the press follows at once, without waiting for the cover's own call to come back.
                const putCover = win.webContents.mainFrame.executeJavaScript(`(() => { const c = document.createElement('div'); c.id = '__parentCover'; c.style.cssText = 'position:fixed;left:${left}px;top:${top}px;width:${Math.round(buttonRect.width)}px;height:${Math.round(buttonRect.height)}px;z-index:2147483647;pointer-events:none;background:rgba(255,0,0,0.25)'; document.body.appendChild(c); return new Promise((r) => { requestAnimationFrame(() => requestAnimationFrame(() => r(true))); setTimeout(() => r(false), 1500); }); })()`, true).catch(() => undefined);
                if (parentCoverLead > 0) await putCover;
                if (parentCoverLead > 0) await new Promise((r) => setTimeout(r, Math.min(2000, parentCoverLead)));
                log(`sealed-click: press ${Math.round(parentCoverLead)} ms after the parent cover`);
              }
              if (typeof coverLead === "number") {
                // The lead counts from the frame that drew the cover (two animation frames after it went in), never from when the call returned, so a loaded machine does not shorten it. A cover drawn `coverLead` ms before the press, on a button the page has long reported ready: the press must not land.
                await frame.executeJavaScript(`(() => { const b = document.querySelector('.seal-button'); if (!b) return; const c = document.createElement('div'); c.style.position = 'absolute'; c.style.inset = '0'; c.style.zIndex = '9999'; c.style.pointerEvents = 'none'; b.parentElement?.insertBefore(c, b); return new Promise((r) => { requestAnimationFrame(() => requestAnimationFrame(() => r(true))); setTimeout(() => r(false), 1500); }); })()`, true).catch(() => undefined);
                await new Promise((r) => setTimeout(r, Math.max(0, Math.min(2000, coverLead))));
                log(`sealed-click: press ${Math.round(coverLead)} ms after the cover`);
              }
              if (classicBars === true) {
                // The press goes only to the frame that is there with the style in it, read back now; otherwise no press this
                // time and the loop looks again (the test's claim, a real press under classic bars, is unchanged).
                const here = findSealedFrame();
                const r = here === frame ? await barsIn(frame, false) : { held: false, client: "", why: "the sealed frame was replaced" };
                if (!r.held) {
                  if (cdp) { try { win.webContents.debugger.detach(); } catch { /* quitting soon anyway */ } }
                  log(`sealed-click: classic scroll bars not on the frame that would take the press (${r.why}); no press this time, looking again`);
                  throw new Error("sealed frame moved");
                }
              }
              await dispatch("mousePressed");
              await dispatch("mouseReleased");
              if (doubleClick === true) {
                // A second press while the first answer is still in flight must not land (should-fix 3).
                await new Promise((r) => setTimeout(r, 300));
                await dispatch("mousePressed");
                await dispatch("mouseReleased");
              }
              if (cdp) {
                try {
                  win.webContents.debugger.detach();
                } catch { /* quitting soon anyway */ }
              }
              sealedClicked = true;
              await new Promise((r) => setTimeout(r, 1000));
              const after = await frame.executeJavaScript(
                `(() => { const s = document.querySelector('.state'); return { state: s ? s.textContent : null, answered: document.body.dataset.answered ?? null, presses: (window.__sealedPresses ?? []).slice(0, 4) }; })()`, true).catch(() => null) as { state: string | null; answered: string | null } | null;
              if (after !== null && typeof after === "object") log(`sealed-click: after press state=${String((after as { state?: unknown }).state ?? "")} answered=${String((after as { answered?: unknown }).answered ?? "")} presses=${JSON.stringify((after as { presses?: unknown }).presses ?? [])}`);
              const rootAfter = await win.webContents.executeJavaScript(
                `(() => ({ presses: (window.__rootPresses ?? []).slice(0, 4) }))()`, true).catch(() => null) as { presses: unknown } | null;
              if (rootAfter !== null && typeof rootAfter === "object") log(`sealed-click: root presses=${JSON.stringify((rootAfter as { presses?: unknown }).presses ?? [])}`);
              if (mossFrame !== undefined) {
                const mossAfter = await mossFrame.executeJavaScript(
                  `(() => ({ presses: (window.__mossPresses ?? []).slice(0, 4) }))()`, true).catch(() => null) as { presses: unknown } | null;
                if (mossAfter !== null && typeof mossAfter === "object") log(`sealed-click: moss presses=${JSON.stringify((mossAfter as { presses?: unknown }).presses ?? [])}`);
              }
              }
            } else {
              log(`sealed-click: no button rect (button=${buttonRect === null ? "null" : "ok"} chain=${chainOk ? "ok" : "null"})`);
            }
          } else {
            log(`sealed-click: no sealed frame`);
          }
        } catch { /* bad spec, or a sealed frame that moved before the press (logged): no click this time */ }
      }
    }
    // The fallback card: if no sealed frame was clicked and the fallback run is enabled, click the fallback window's
    // Approve button so its answer rides `card.answer` to the fake daemon (unpackaged runs only). Gated on the
    // fallback window itself, not the shell.
    if (!sealedClicked && SMOKE_SEALED_FALLBACK) {
      for (const w of BrowserWindow.getAllWindows()) {
        if (w === win || w.isDestroyed()) continue;
        if (!w.webContents.getURL().startsWith("moss-sealed://")) continue;
        log(`sealed-click: fallback frame found ${w.webContents.getURL().split("?")[0]!.slice(0, 80)}`);
        const frame = w.webContents.mainFrame;
        const fallbackRaw = await frame.executeJavaScript(
          `(() => { const b = document.querySelector('.seal-button'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; })()`, true).catch(() => null) as { x: number; y: number; width: number; height: number } | null;
        const buttonRect = fallbackRaw !== null && typeof fallbackRaw === "object" && typeof (fallbackRaw as { x?: unknown }).x === "number" ? fallbackRaw as { x: number; y: number; width: number; height: number } : null;
        if (buttonRect !== null) {
          // Viewport coordinates for this window's own webContents (not screen coordinates).
          const centerX = Math.round(buttonRect.x + buttonRect.width / 2);
          const centerY = Math.round(buttonRect.y + buttonRect.height / 2);
          // Record what the fallback page hears, so a silent gate shows up in the log (the part path's presses=).
          await frame.executeJavaScript(`(() => { window.__fbEvents = []; for (const t of ["pointerover", "pointerdown", "click"]) document.addEventListener(t, (e) => window.__fbEvents.push([t, Math.round(e.clientX), Math.round(e.clientY), e.isTrusted, e.target instanceof Element ? (e.target.closest(".seal-button") !== null ? "button" : e.target.tagName) : "?"]), true); })()`, true).catch(() => null);
          // The fallback's own gates: the pointer must enter after the window shows, and a second after it shows.
          // Move there first so pointerover fires, wait out the 1 s, then press. A second move right before the
          // press covers a first one lost while the page still loaded. CDP input (like the part path): sendInputEvent
          // does not reach the page here. Test-only on every axis (B1): a packaged app never attaches the debugger,
          // whatever env vars it started with.
          const fbInputAllowed = (typeof __MOSS_TEST_BUILD__ === "string" && headless) || sealedInputAllowed({ packaged: app.isPackaged, headless });
          let fbCdp = false;
          if (fbInputAllowed) {
            try {
              if (!w.webContents.debugger.isAttached()) w.webContents.debugger.attach("1.1");
              fbCdp = w.webContents.debugger.isAttached();
            } catch { /* fall back to sendInputEvent */ }
          }
          const fbDispatchRaw = !fbInputAllowed
            ? async (_kind: "mouseMoved" | "mousePressed" | "mouseReleased") => { /* refused: test input stays in test runs */ }
            : fbCdp
              ? async (kind: "mouseMoved" | "mousePressed" | "mouseReleased") => { await w.webContents.debugger.sendCommand("Input.dispatchMouseEvent", { type: kind, x: centerX, y: centerY, ...(kind === "mouseMoved" ? {} : { button: "left", clickCount: 1 }) }).catch(() => undefined); }
              : async (kind: "mouseMoved" | "mousePressed" | "mouseReleased") => { void w.webContents.sendInputEvent({ type: kind === "mouseMoved" ? "mouseMove" : kind === "mousePressed" ? "mouseDown" : "mouseUp", x: centerX, y: centerY, ...(kind === "mouseMoved" ? {} : { button: "left" as const }) }); };
          // As above: this test input is not seen by `before-mouse-event`, so main learns the point it presses itself.
          const fbDispatch = async (kind: "mouseMoved" | "mousePressed" | "mouseReleased") => {
            if (kind === "mousePressed" && fbInputAllowed) windowDowns.set(w.id, { x: centerX, y: centerY, at: Date.now() });
            await fbDispatchRaw(kind);
          };
          log(`sealed-click: fallback input via ${!fbInputAllowed ? "refused" : fbCdp ? "cdp" : "sendInputEvent"}`);
          await fbDispatch("mouseMoved");
          await new Promise((r) => setTimeout(r, 1300));
          if (w.isDestroyed()) break;
          log(`sealed-click: fallback press sent at ${centerX},${centerY}`);
          await fbDispatch("mouseMoved");
          await new Promise((r) => setTimeout(r, 120));
          if (w.isDestroyed()) break;
          await fbDispatch("mousePressed");
          await fbDispatch("mouseReleased");
          if (fbCdp) {
            try {
              w.webContents.debugger.detach();
            } catch { /* quitting soon anyway */ }
          }
          sealedClicked = true;
          await new Promise((r) => setTimeout(r, 1000));
          const fbAfter = await frame.executeJavaScript(
            `(() => ({ events: (window.__fbEvents ?? []).slice(0, 8), answered: document.body.dataset.answered ?? null }))()`, true).catch(() => null) as { events: unknown; answered: string | null } | null;
          if (fbAfter !== null && typeof fbAfter === "object") log(`sealed-click: fallback after press events=${JSON.stringify((fbAfter as { events?: unknown }).events ?? [])} answered=${String((fbAfter as { answered?: unknown }).answered ?? "")}`);
        }
        break;
      }
    }
    // The UI test's user: once everything has drawn (so a part asking for a menu before has been refused), a Shift
    // press in each window, which the menu gate counts as the user's input.
    if (drawn && process.env.MOSS_SMOKE_INPUT === "1") {
      for (const w of [win, ...[...surfaces.values()].map((x) => x.win)]) {
        if (w.isDestroyed()) continue;
        w.webContents.sendInputEvent({ type: "keyDown", keyCode: "Shift" });
        w.webContents.sendInputEvent({ type: "keyUp", keyCode: "Shift" });
      }
    }
    // The UI test's user, for a page that needs the user's click (a file picker): a left click at the top left of each surface
    // window, every beat, until what the test waits for has drawn. The page decides what a click means.
    let clickSaid = false;
    if (drawn && process.env.MOSS_SMOKE_INPUT === "click") {
      // A hidden window takes no input events of its own, so the click goes by the debugger (the sealed fallback's way), and
      // the main process counts it as the user's (the SendGate) as `before-mouse-event` would.
      for (const w of [...surfaces.values()].map((x) => x.win)) {
        if (w.isDestroyed()) continue;
        try {
          if (!w.webContents.debugger.isAttached()) w.webContents.debugger.attach("1.3");
          sends.input(w.id);
          // Not awaited: a hidden page may not acknowledge the event.
          for (const type of ["mousePressed", "mouseReleased"]) void w.webContents.debugger.sendCommand("Input.dispatchMouseEvent", { type, x: 24, y: 24, button: "left", clickCount: 1 }).catch(() => undefined);
          if (!clickSaid) { clickSaid = true; log(`smoke click: sent to a surface window (visible=${String(w.isVisible())})`); }
        } catch (err) { if (!clickSaid) { clickSaid = true; log(`smoke click: ${String(err).slice(0, 120)}`); } }
      }
    }
    // The fixture requests its size asynchronously. WebGL text means the
    // listener exists, but Chromium may still be routing input to the root.
    // Wait for the resized surface and an actual frame, then let its own
    // trusted dragover acknowledge the gesture before the one drop.
    if (!app.isPackaged && process.env.MOSS_SMOKE_DROP !== undefined) {
      const media = surfaceFacts.find(s => s.id === "media" && s.bounds.width === 360 && s.bounds.height === 160);
      const target = media?.frames.find(f => f.origin === "moss-plugin://fixture-media" && f.rendered && f.text.includes("webgl:"));
      const w = [...surfaces.values()].find(s => s.id === "media" && s.pluginId === "fixture-media")?.win;
      if (target && w && !w.isDestroyed()) {
        const data = { items: [], files: [process.env.MOSS_SMOKE_DROP], dragOperationsMask: 1 };
        // The middle of the fixture, clear of the video element's native drag handling.
        const sendDrag = (type: string) => w.webContents.debugger.sendCommand("Input.dispatchDragEvent", { type, x: 180, y: 80, data });
        if (dropPhase === "waiting for media") {
          dropPhase = "painting";
          const wc = w.webContents;
          void wc.capturePage().then(async image => {
            if (image.isEmpty() || w.isDestroyed()) { dropPhase = "no surface paint"; return; }
            if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
            dragTarget = w.id;
            dropPhase = "entering";
            await sendDrag("dragEnter");
            await sendDrag("dragOver");
            dropPhase = "waiting for trusted dragover";
          }).catch(() => { dropPhase = "drag setup failed"; });
        } else if (dropPhase === "waiting for trusted dragover" && dragTarget === w.id && target.mediaDragOver) {
          dropPhase = "sending drop";
          try {
            await sendDrag("drop");
            dropPhase = "sent";
            log("smoke drop: sent to a surface window");
          } catch { dropPhase = "drop failed"; }
        }
      }
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  // Time for what the parts set going to happen (the DNS probe's lookups).
  const settle = Number(process.env.MOSS_SMOKE_SETTLE_MS ?? "0");
  if (settle > 0) await new Promise((r) => setTimeout(r, Math.min(settle, 10_000)));
  const metrics = app.getAppMetrics();
  const shellFrame = frames.find((f) => f.origin === "moss-plugin://moss");
  let captured: string | undefined;
  if (args.capture !== undefined) {
    try {
      const image = await win.webContents.capturePage();
      writeFileSync(args.capture, image.toPNG());
      captured = args.capture;
    } catch (err) {
      captured = `failed: ${String(err)}`;
    }
  }
  report({
    ok: shellFrame?.shell === true,
    profile: identity.profile,
    appId: identity.appId,
    name: app.getName(),
    version: app.getVersion(),
    packaged: app.isPackaged,
    platform: process.platform,
    arch: process.arch,
    electron: process.versions.electron,
    windows: BrowserWindow.getAllWindows().length,
    visibleWindows: BrowserWindow.getAllWindows().filter((w) => w.isVisible()).length,
    title: win.getTitle(),
    pair: pair.state.kind,
    appearance: nativeTheme.shouldUseDarkColors ? "dark" : "light",
    safeMode: runtime.safeMode,
    // How Chromium puts the windows together ("enabled", or "disabled_software" without graphics).
    drawing: app.getGPUFeatureStatus().gpu_compositing,
    material: runtime ? (process.platform === "darwin" ? "vibrancy" : process.platform === "win32" ? (windowsHasAcrylic(osRelease()) ? "acrylic" : "none") : "none") : "none",
    frames: frames.map((f) => ({ ...f, sandboxed: metrics.find((m) => m.pid === f.osPid)?.sandboxed ?? null })),
    mounts: runtime.stats(),
    surfaces: surfaceFacts,
    ...(!app.isPackaged && process.env.MOSS_SMOKE_DROP !== undefined ? { dropPhase } : {}),
    // The hidden windows of the background parts that run now (`app.background`), each its own.
    backgrounds: [...backgrounds.keys()],
    web: webFacts,
    ...(cameBack !== undefined ? { cameBack } : {}),
    ...(toldOfLost !== undefined ? { toldOfLost } : {}),
    ...(surfaceBack !== undefined ? { surfaceBack } : {}),
    housing: (() => {
      if (screens === null) screens = loadScreens(join(here, "native", "screen.node"), log);
      return { addOn: screens !== undefined, notch: housingFor(screen.getPrimaryDisplay().id, screens) };
    })(),
    captured,
  });
  if (process.env.MOSS_SMOKE_KEEP === "1") return;
  await requestQuit("smoke");
}
