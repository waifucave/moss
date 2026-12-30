import { saidWords } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { windowText } from "../shared/window-words";
import { PicturesSent } from "../shared/view-pictures";
import { setWindowStrings } from "@waifucave/moss-plugin-sdk/ui/bridge";
import japanese from "../window/locales/ja.json" with { type: "json" };
import { parseBasicReply, sessionKey } from "../shared/basic-reply";
import { createRequire } from "node:module";
import { streetTiles } from "./map-tiles";
import { MenuPanel } from "./menu-panel";
// MOSS's main process (spec §1.2, §3.1, §3.4, §3.5, §5.5, §6.10): the app for bots, a fixed built-in window on the shared
// engine. It connects as the `app` role with `surface: "moss"`. Its fixed top page never mounts a plugin.
// Installed editors have their own documents and plugin connections. Sealed cards are frames that MOSS's
// own store mints (`moss-sealed://card/…`), whose presses MOSS's main process judges itself (press.ts) and answers with
// MOSS's own key (answer-key.ts). Quitting MOSS stops nothing: the engine, the host and every bot keep working.
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, nativeTheme, Notification, powerMonitor, protocol, safeStorage, screen, session, shell, systemPreferences, webContents, webFrameMain, type IpcMainEvent, type IpcMainInvokeEvent, type Session, type WebFrameMain } from "electron";
import { randomUUID } from "node:crypto";
import { hostname, release as osRelease } from "node:os";
import { setupProgress } from "@waifucave/moss-app-release/setup-progress";
import { engineGone } from "@waifucave/moss-app-release/engine-gone";
import { existsSync, readFileSync, rmSync, watchFile, writeFileSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { APP_METHODS, BOT_FILES_MAX, IMAGE_ATTACH_MAX_LONG_EDGE, shortAccessCardOf, unlockGivenOf, BotFace as ProtocolBotFace, CORE_EVENT_NOTIFICATION, MessageReplyOn, ReleaseChangedEvent, TOOL_AVAILABILITIES, type MossHelloResult, type ToolAvailability } from "@waifucave/moss-protocol";
import { adoptHomeEngine, afterAdopt, cliLauncher, engineResetCommand, installEngineCopy, engineAnswered, prepareHomeEngine, startEngineThroughOs, TakeOnce, type AutostartStatus, type LoginResult } from "@waifucave/moss-app-release/engine-launch";
import { engineRoomMissing, roomText, startRoomMissing } from "@waifucave/moss-app-release/room";
import { BRING_ANSWER_MS, createRelease, type ReleaseNotice } from "@waifucave/moss-app-release/release";
import { InstallAttempts, InstallGate, MOSS_APP_FEED_PREFIX, runsFromImage, startUpdater, updateNotice, WentBack, type Updater } from "@waifucave/moss-app-release/updater";
import { AppLog, appLogPath, LineLimiter, MOSS_APP_LOG_FILE } from "@waifucave/moss-app-release/app-log";
import { appOwnLoad, StallWatch } from "@waifucave/moss-app-release/stall-watch";
import { installGpuGuard, nodeGpuFiles, watchDrawing } from "@waifucave/moss-app-release/gpu-guard";
import { visibleOnXvfb, xServerNow } from "@waifucave/moss-app-release/xvfb-visible";
import { leaveAtSignal } from "@waifucave/moss-app-release/system-end";
import { Answers, Leaving } from "@waifucave/moss-app-release/leaving";
import { keepLastLook, readLastLook } from "@waifucave/moss-app-release/last-look";
import { StartClock } from "@waifucave/moss-app-release/start-time";
import { answerAside, SmallWindow, useShown } from "@waifucave/moss-app-release/small-window";
import { reviewAnswer } from "../../../../packages/app-release/src/card-review";
import { devCopyOf, devCopyTitle } from "@waifucave/moss-app-release/dev-copy";
import { watchAway, WINDOW_PAUSED_CHANNEL, WINDOW_PAUSED_SYNC_CHANNEL, WINDOW_RESTING_CHANNEL, WindowPauseTracker } from "@waifucave/moss-app-release/window-pause";
import { bringWindowForward, cardNotice, CardNotices, cardOver, needsYouShown, OwnChangeNotifier, systemId, takeLeft } from "./needs-you";
import { MESSAGE_MAX, NOTIFICATION_KEYS, type NotificationKey } from "../shared/view";
import { fileLine } from "./file-log";
import { REPLY_FAILURE } from "../../../../packages/app-release/src/reply-log";
import { takeEraseResult } from "./erase-outcome";
import { daemonEndpoint, dial, type DaemonClient } from "./client";
import { bundlePathOf, carriesHost, runningFolderOf, writeOwnRecord } from "./install-record";
import { EngineConnection, locateEngine, tokenPath, type ConnectionState } from "./connection";
import { asksAgain, mossInstallGateDeps, releaseBanner, releaseChoice, releaseCard, updateLine } from "./release";
import { MossEngine, routineEditOf, routineNewOf } from "./engine";
import { BotTabTakeOver } from "./take-over";
import { RemoteScreens } from "@waifucave/moss-app-release/remote-screen";
import { startAccountSignIn } from "./account-sign-in";
import { PAGE_SCHEME, PageFrames } from "./page-frames";
import { fitPictures, PickedAttachments, STORE_FILES_MAX, type Taken, smallerCopy } from "./attachments";
import { USER_SEND_PICTURES_MAX } from "@waifucave/moss-protocol/raster-picture";
import { Editors, EDITOR_SCHEME } from "./editors";
import { Figures, FIGURE_SCHEME } from "./figures";
import { canShow, DragsOut, fileNameOf, FilePreviews } from "./shown-files";
import { appMenuTemplate, closesMenuPanel, runAppShortcut } from "./app-menu";
import { tellQuit, windowsClosedQuits } from "./quit";
import { IconMenu, MOSS_ICON_FLAGS, type IconAsk } from "@waifucave/moss-app-release/icon-menu";
import { OpenedPaths, pathsIn, sorted } from "@waifucave/moss-app-release/opened-paths";
import { botIconRows } from "./icon-rows";
import type { BotEdit, ShowWhat } from "../shared/view";
import { devAppIcon, engineHome, MAIN_WINDOW_ID, mossIdentity, parseLaunchArgs, resolveProfile, WINDOW_PARTITION } from "./identity";
import { answerWindowSettings } from "./window-settings";
import { APP_ICON_ROTATE_MS, appIconDirs, appIconFile, nextAppIcon, parseAppIconChoice, parseAppIconSetting, serializeAppIconSetting, shownAppIcon, systemAppIcon, type AppIconChoice } from "./app-icon";
import { fileVault, isOwnKeyCard, memoryVault, OWN_KEY_CARD_WORDS, ProgramAnswerKey, safeStorageVault, vaultChoice } from "./answer-key";
import { refusedLaunchSwitches } from "./debug-guard";
import { PresenceReporter } from "./presence";
import { answerPress, CardFrameHeights, COPY_PRESS_MS, copyAllowed, PressRecord, refusalWords, windowPointOf, writeRefusalWords, type WriteTake } from "./press";
import { buttonAt, inWindow, MISS_BOUND_MS, MissWatch, type Box } from "./sealed-miss";
import { watchSealedDraw, type RedrawDeps } from "./sealed-redraw";
import { coverOfPress, loadWindowList, windowIdOfMediaSource, type WindowList } from "./overlap";
import { OWN_ELEMENT, SealedFrames } from "./sealed";
import { SETTINGS_CALLS, settingsParams } from "./settings-calls";
import { parsePressRef } from "./press-bound";
import { FRESH_LIMIT_MS, SEALED_BARS, ownCardPage } from "./sealed-pages";
import { answerColours } from "./card-colours";
import { thinBarsOn } from "@waifucave/moss-plugin-sdk/scroll-bars";
import { alwaysSentence, summarize as summarizeCard } from "./card-summary";
import { isTalkKey, Talk } from "./voice";
import { CLEAR_BACKING, materialOf, materialOptions, titleBar, type Material } from "./window-plan";
import { linuxSession } from "../../../desktop/src/main/window";
import { runSmoke, runRender, runIdleMeasure, renderTheme, nativeDay } from "./test-runs";
import { referencePicture } from "./reference-picture";

declare const __MOSS_TEST_BUILD__: string | false;

const here = dirname(fileURLToPath(import.meta.url));
const profile = resolveProfile(process.env);
const identity = mossIdentity(profile);
const args = parseLaunchArgs(process.argv);
const headless = args.headless;
// A test-marked build: the compile-time label tested INLINE at every use (never through a const), so a release build's
// bundler folds each test-only path out and the release build's marker gate finds none of it (scripts/test-build.ts).
// The dev overrides (the engine binary, the token, the user-data folder) count only in an unpackaged or dev run.
const devOverrides = !app.isPackaged || profile === "dev";
const home = engineHome(process.env);
const guideProgress = setupProgress(home, "moss");
const localEnvironment = hostname().split(".")[0];
/** The dev copy (`bun run dev:copy`; unpackaged and dev only, never a packaged build): its mark in the title. */
const devCopy = devCopyOf(process.env, { packaged: app.isPackaged, profile });
const devIcon = devAppIcon({ profile, packaged: app.isPackaged, platform: process.platform });

// The app icon family (app-icon.ts): the choice is kept in userData, applied at launch and, when automatic,
// changed every few hours. A dev copy keeps its dev icon instead (devIcon above), so it never looks like the release app.
function appIconSettingPath(): string {
  return join(app.getPath("userData"), "app-icon.json");
}
let appIconChoice: AppIconChoice = "auto";
let appIconLoaded = false;
// A deliberate family selection (including rotation) overrides the system
// icon. A fresh install keeps Apple's native clear and tinted variants.
let appIconChosen = false;

/** The stored choice, read once (after the userData override above has run, so tests and dev read their own). */
function loadedAppIconChoice(): AppIconChoice {
  if (!appIconLoaded) {
    appIconLoaded = true;
    try { appIconChoice = parseAppIconSetting(readFileSync(appIconSettingPath(), "utf8")); appIconChosen = true; } catch { appIconChoice = "auto"; }
  }
  return appIconChoice;
}
let appIconCurrent: number | undefined;
/** Keeps the person's choice of icon and wears it. */
function wearAppIcon(choice: AppIconChoice): boolean {
  appIconLoaded = true;
  appIconChosen = true;
  appIconChoice = choice;
  appIconCurrent = choice === "auto" ? nextAppIcon(appIconCurrent, Math.random) : Number(choice);
  try { writeFileSync(appIconSettingPath(), serializeAppIconSetting(choice)); } catch { return false; }
  applyAppIcon();
  return true;
}

function applyAppIcon(): void {
  if (headless || devIcon.window !== undefined) return;
  const choice = loadedAppIconChoice();
  const mac = process.platform === "darwin";
  if (mac && systemAppIcon(app.isPackaged, process.getSystemVersion(), appIconChosen)) return;
  appIconCurrent = devIcon.dock !== undefined && !appIconChosen ? 1 : shownAppIcon(choice, appIconCurrent, Math.random);
  const dark = mac ? systemPreferences.getUserDefault("AppleInterfaceStyle", "string") === "Dark" : nativeTheme.shouldUseDarkColors;
  const file = appIconFile(appIconCurrent, dark);
  const path = appIconDirs(app.getAppPath()).map((d) => join(d, file)).find((f) => existsSync(f));
  if (path === undefined) {
    if (devIcon.dock !== undefined) app.dock?.setIcon(join(app.getAppPath(), devIcon.dock));
    return;
  }
  if (mac) app.dock?.setIcon(path);
  else if (mainWindow !== undefined && !mainWindow.isDestroyed()) mainWindow.setIcon(path);
}

function rotateAppIcon(): void {
  if (loadedAppIconChoice() !== "auto") return;
  if (process.platform === "darwin" && !appIconChosen && (devIcon.dock !== undefined || systemAppIcon(app.isPackaged, process.getSystemVersion(), false))) return;
  appIconCurrent = nextAppIcon(appIconCurrent, Math.random);
  applyAppIcon();
}


app.setName(identity.productName);
if (process.platform === "win32") app.setAppUserModelId(identity.appId);
// Its own user data: never MOSS Code's, never a real one from a test (MOSS_USER_DATA, a dev or test run's temp folder).
// A test-marked build takes it packaged too (the try's test twin): it refuses to start without one, below.
const userDataOverride = devOverrides || (typeof __MOSS_TEST_BUILD__ === "string") ? process.env.MOSS_USER_DATA : undefined;
if (userDataOverride !== undefined && userDataOverride !== "") app.setPath("userData", userDataOverride);
if ((typeof __MOSS_TEST_BUILD__ === "string")) {
  // The label itself, as MOSS Code's main prints it: the test twin's marker gate looks for it in the built app
  // (scripts/test-build.ts asarMarkerProblems), and a real build compiles this whole branch out.
  process.stdout.write(`[moss] ${__MOSS_TEST_BUILD__}: a test-marked build, never for release\n`);
  // A test build keeps off the login keychain (Chromium's mock keychain) and refuses a real user-data folder.
  app.commandLine.appendSwitch("use-mock-keychain");
  if (userDataOverride === undefined || userDataOverride === "") {
    console.error("moss: refusing to start: this is a test-marked build, and MOSS_USER_DATA isn't set to a temp folder");
    app.exit(2);
  }
}
// A GPU that keeps dying must not end in Chromium's "GPU process isn't usable. Goodbye.": after two unexpected GPU exits in a run the next start
// draws in software (before `ready`); the flag clears itself (packages/app-release/src/gpu-guard.ts). Nothing is shown.
const gpuGuard = installGpuGuard(app, nodeGpuFiles, (l) => console.log(`moss: ${l}`));
// Told to its page and to every open window: bars are opaque while there are no graphics to blur with.
const drawnPlain = watchDrawing(app, (plain) => { for (const w of BrowserWindow.getAllWindows()) w.webContents.send("moss:opaque", plain); });
/** MOSS's one end, whoever asks for it: a Quit, the system, an update; it waits for the answers going out to its own pages (leaving.ts). */
const pageAnswers = new Answers();
const ways = new Leaving({ app, answers: pageAnswers, windows: () => BrowserWindow.getAllWindows(), log: (line) => log(line) });
if (headless) {
  // Nothing on the screen and no sound: no Dock icon, no window shown, every page muted.
  app.commandLine.appendSwitch("mute-audio");
  // A Windows runner has no GPU: Chromium's GPU process dies on each frame there and, after a few deaths, takes the whole app down
  // ("GPU process isn't usable. Goodbye." in the setup unit's second window). A test-marked headless build draws in software.
  if (process.platform === "win32" && typeof __MOSS_TEST_BUILD__ === "string") app.commandLine.appendSwitch("disable-gpu");
  if (process.platform === "darwin") app.dock?.hide();
}

// No debugging door (debug-guard.ts): checked before any window or engine connection. A test-marked headless run that
// asks for its DevTools port (the acceptance's) takes `--remote-debugging-port` alone.
{
  const testDebug = typeof __MOSS_TEST_BUILD__ === "string" && headless && process.env.MOSS_TEST_DEBUG === "1";
  const refused = refusedLaunchSwitches({ argv: process.argv, hasSwitch: (n) => app.commandLine.hasSwitch(n), packaged: app.isPackaged, env: process.env, testDebug });
  if (refused.length > 0) {
    console.error(`moss: refusing to start with ${refused.map((n) => `--${n}`).join(", ")}: they would let another program drive MOSS's window`);
    app.exit(2);
  }
}

const APP_SCHEME = "moss-app";
const SEALED_SCHEME = "moss-sealed";
/** The connectors' pages open in the window (MCP Apps). */
const pageFrames = new PageFrames();
let filePreviews = new FilePreviews();
protocol.registerSchemesAsPrivileged([APP_SCHEME, SEALED_SCHEME, PAGE_SCHEME, EDITOR_SCHEME, FIGURE_SCHEME].map((scheme) => ({ scheme, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: scheme === APP_SCHEME || scheme === EDITOR_SCHEME } })));

const logLines: string[] = [];
// MOSS's own file under the home's logs (`<home>/logs/moss-app.log`, the shared writer MOSS Code's `app.log` uses): a refused
// send or press leaves its reason here though the app is packaged and nobody watches its output. Bots can read the home's logs,
// so the file gets only what `fileLine` (file-log.ts) lets through: checks and ms, lifecycle lines, error kinds; never an
// error's text, a card's id or text, or a bot's name. The process's output and the memory keep every line as before.
const appLog = new AppLog(appLogPath(home, MOSS_APP_LOG_FILE));
function log(line: string): void {
  const text = `${new Date().toISOString()} ${line}`;
  logLines.push(text);
  if (logLines.length > 2_000) logLines.shift();
  console.log(`moss: ${line}`);
  appLog.write(fileLine(line));
}
// Where the start's seconds go: one line per step with its milliseconds since the process started (start-time.ts).
const startClock = new StartClock(log);
startClock.at("main process running");

const sealed = new SealedFrames("moss");
const engine = new MossEngine(sealed, log);
// The press record's stall watch: how long this process itself was not running since a press (press.ts `takeWrite`).
const stalls = new StallWatch({ ownLoad: appOwnLoad(() => app.getAppMetrics()) });
const record = new PressRecord(Date.now, stalls);
const presence = new PresenceReporter(log);
const answerKey = new ProgramAnswerKey((() => {
  // The acceptance's kept key is read only in a test-marked build (the label tested inline, so a real build has none of it).
  const testKeyFile = typeof __MOSS_TEST_BUILD__ === "string" ? process.env.MOSS_TEST_ANSWER_KEY : undefined;
  const linuxPlainText = process.platform === "linux" && app.isPackaged && !headless && !(typeof __MOSS_TEST_BUILD__ === "string") ? (() => { try { return safeStorage.getSelectedStorageBackend() === "basic_text"; } catch { return true; } })() : false;
  const choice = vaultChoice({ packaged: app.isPackaged, headless, testBuild: typeof __MOSS_TEST_BUILD__ === "string", profile, platform: process.platform, ...(testKeyFile !== undefined && isAbsolute(testKeyFile) ? { testKeyFile } : {}), linuxPlainText, devCopy: devCopy !== undefined });
  if (choice.kind === "file") return fileVault(choice.file);
  if (choice.kind === "safe-storage") return safeStorageVault(join(app.getPath("userData"), "answer-key"), safeStorage, process.platform, log);
  return memoryVault();
})(), log);
let device: string | undefined;
let mainWindow: BrowserWindow | undefined;
let menuPanel: MenuPanel | undefined;
let menuBot: string | undefined;
function senderWindow(event: IpcMainEvent | IpcMainInvokeEvent) {
  const panel = menuPanel?.window;
  return panel && !panel.isDestroyed() && panel.webContents === event.sender ? panel : mainWindow;
}
/** Tracks whether MOSS's window is hidden, minimised, or covered by OS lock/sleep so living faces draw 0 frames when unseen. */
const windowPause = new WindowPauseTracker();
function pushWindowPaused(win: BrowserWindow, paused: boolean, channel = WINDOW_PAUSED_CHANNEL): void {
  if (win.isDestroyed()) return;
  for (const f of win.webContents.mainFrame.framesInSubtree) {
    if (!f.detached) f.send(channel, paused);
  }
}
/** Taking a bot's browser tab over from the side panel (take-over.ts): a take needs the person's own press in the window. */
const takeOver = new BotTabTakeOver({
  request: (method, params, ms) => engine.request(method, params, ms),
  picture: (id) => engine.pictureInfo(id),
  pressed: () => mainWindow !== undefined && !mainWindow.isDestroyed() && personPressed(mainWindow, "taking a tab"),
  viewOpened: (stream) => engine.viewStream(stream, true),
  viewClosed: (stream) => engine.viewStream(stream, false),
});
engine.onTab((e) => takeOver.tabEvent(e));
/** Another computer's screen in the side panel (remote-screen.ts): the engine's window door, bytes to and from the window. */
const remoteScreens = new RemoteScreens({ request: (method, params, ms) => engine.request(method, params, ms) });
engine.onStreamEvent((method, params) => remoteScreens.notification(method, params));
engine.onConnectionLost(() => remoteScreens.connectionLost());
remoteScreens.onData((session, bytes) => { const w = mainWindow; if (w !== undefined && !w.isDestroyed()) w.webContents.send("moss:screen-data", session, bytes); });
remoteScreens.onEnd((session, why) => { const w = mainWindow; if (w !== undefined && !w.isDestroyed()) w.webContents.send("moss:screen-end", session, why); });
takeOver.onHeld((tab, held) => { const w = mainWindow; if (w !== undefined && !w.isDestroyed()) w.webContents.send("moss:take-held", tab, held); });
/** What the window shows now, as its page said (checked against the bots the engine has). */
let showing: { bot: string } | { page: string } = { page: "none" };

const release = readRelease();
function readRelease(): string {
  // The app's version is the release (`VERSION`, stamped into package.json by the version scripts); a test build may stand
  // in another (the release rows' stamps), which a real build never reads.
  const stamp = typeof __MOSS_TEST_BUILD__ === "string" ? process.env.MOSS_TEST_APP_RELEASE : undefined;
  return stamp !== undefined && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(stamp) ? stamp : app.getVersion();
}

// ---- One release for everything (spec §3.1; lane PK): MOSS carries the engine and the host, and runs alone ----
// The engine this copy carries, and the one installed under the home (`engine install`, at start): every start through the
// OS goes through the home's copy, the newest installed, never this app's own once one is there (removing MOSS must not
// break MOSS Code's login start, nor the other way round).
const bundledEngine = locateEngine({ env: devOverrides ? process.env : {}, packaged: app.isPackaged, resourcesPath: process.resourcesPath });
let installedEngine: string | undefined;
/** The engine's placement under the home (`adoptHomeEngine`, started at launch beside the first dial): every OS start waits for it. */
let adopted: Promise<void> = Promise.resolve();
/** The login item's status the placement read: the first OS start uses it instead of asking the binary again. */
const adoptedStatus = new TakeOnce<AutostartStatus>();
/** The start `engine prepare` already asked the OS for (nothing answered), and how it went: the first OS start answers with it. */
const adoptedStart = new TakeOnce<LoginResult>();
/** Stopped once the app really quits (`will-quit`: a quit the person called off doesn't count): an `engine prepare` still running is told to start nothing (its SIGTERM). */
const prepareStop = new AbortController();
app.on?.("will-quit", () => prepareStop.abort());
let updater: Updater | undefined;
/** Settled once `updater` is there. */
let updaterStarts: Promise<void> | undefined;
/** What came of the installs this version started. */
const attempts = new InstallAttempts(home, "moss", app.getVersion(), log);
/** Whether the person put this earlier copy in a newer one's place. */
const wentBack = new WentBack(home, "moss", app.getVersion(), log);
/** Whether nothing answers on the engine's endpoint and its process has ended, within `maxMs`. */
const noEngine = (maxMs?: number) => engineGone({ home, log: maxMs === undefined ? log : () => {}, answers: async () => { const c = await dial(daemonEndpoint(home), 500); c?.close(); return c !== undefined; } }, maxMs);
/** When MOSS's downloaded update installs: at the engine's first idle moment, the engine (and the host) stopped first
 *  (release.ts `mossInstallGateDeps`); never at the person's Quit. */
const installs = new InstallGate(mossInstallGateDeps({
  dirty: () => editors.dirty,
  client: () => connection.client,
  stopApp: () => { presence.stop(); connection.stop(); },
  engineGone: () => noEngine(),
  engineDown: () => noEngine(1_000),
  install: (relaunch) => updater?.install(relaunch) ?? false,
  mayTry: (version) => attempts.mayTry(version),
  heldBack: (version) => wentBack.holds(version),
  changed: () => showUpdate(),
  began: (version) => attempts.began(version),
  withdrawn: () => attempts.withdrawn(),
  notBegun: (version) => attempts.notBegun(version),
  recover: (relaunch, why) => {
    log(`updater: ${why}; ${relaunch ? "starting again" : "quitting"}`);
    if (relaunch) app.relaunch();
    ways.exit(relaunch ? 0 : 1);
  },
  after: (ms, fn) => { setTimeout(fn, ms); },
  every: (ms, fn) => { const t = setInterval(fn, ms); return () => clearInterval(t); },
  log: (line) => log(line),
}));
/** Starts the engine through the OS as MOSS Code does (`startEngineThroughOs`): registers the login item only when none is
 *  installed (one the person turned off stays off), then `autostart start`. A test build never does. */
async function startEngine(): Promise<boolean> {
  if (bundledEngine === undefined || (typeof __MOSS_TEST_BUILD__ === "string")) return false;
  // The home's copy, once the placement that runs beside the first dial is done (`afterAdopt`); else MOSS's own.
  return await startEngineThroughOs(profile, startClock.launcher(afterAdopt(adopted, () => cliLauncher({ binary: installedEngine ?? bundledEngine, home, profile }), () => adoptedStatus.take(), () => adoptedStart.take())), log);
}
/** The release notice now (behind: updating, offline, can't; ahead: waiting, switching, engine down), or none. */
let releaseNow: ReleaseNotice | undefined;
const { catchUp, event: releaseEvent, bringWatch } = createRelease({
  engineRoom: (bundlePath) => { const missing = engineRoomMissing(bundlePath, home); return missing === undefined ? undefined : roomText(missing); },
  ...((typeof __MOSS_TEST_BUILD__ === "string") ? { stand: { outcome: process.env.MOSS_TEST_UPDATE_OUTCOME, retryMs: process.env.MOSS_TEST_RELEASE_RETRY_MS } } : {}),
  updater: () => updater,
  updaterReady: () => updaterStarts,
  // This MOSS can do nothing until it is updated, so a second try comes at once.
  mayTry: (version) => attempts.mayTry(version, 2),
  began: (version) => attempts.began(version),
  whyNot: () => attempts.whyNot,
  withdrawn: () => attempts.withdrawn(),
  heldBack: (version) => wentBack.holds(version) ? wentBack.from : undefined,
  mayInstall: async () => !editors.dirty,
  // The way out for a MOSS that can never connect: its own engine takes the home's out (`engine reset`); the next start installs its own.
  resetCommand: () => engineResetCommand(bundledEngine, process.env),
  bring: async (p) => {
    const c = connection.client;
    if (c === undefined) throw new Error("not connected");
    return await c.request<{ state: "waiting" | "switching" }>("release.bring", p, BRING_ANSWER_MS);
  },
  startEngine,
  changed: (n) => {
    const before = releaseNow;
    releaseNow = n;
    showConnection(connection.state);
    showUpdate();
    if (asksAgain(before, n)) void offerReleaseChoice(n);
  },
  log: (line) => log(line),
});

function appToken() {
  const fromEnv = devOverrides ? process.env.MOSS_APP_TOKEN : undefined;
  if (fromEnv !== undefined && fromEnv !== "") return fromEnv;
  try {
    const t = readFileSync(tokenPath(home), "utf8").trim();
    return t === "" ? undefined : t;
  } catch {
    return undefined;
  }
}

const editors = new Editors({
  client: () => connection.client, token: appToken, home, assets: join(here, "..", "renderer", "editor"),
  version: app.getVersion(), window: () => mainWindow, pressed: pressedInPage, place: (bot, file) => engine.placeOf(bot, file),
});
const figures = new Figures({ client: () => connection.client, token: appToken, home, assets: join(here, "..", "renderer", "figure"), version: app.getVersion(), window: () => mainWindow, log });
engine.onConnectionLost(() => { editors.disconnect(); figures.disconnect(); });
const connection = new EngineConnection({
  noRoom: () => { const missing = startRoomMissing(home); return missing === undefined ? undefined : roomText(missing); },
  endpoint: daemonEndpoint(home),
  token: appToken,
  release,
  pid: process.pid,
  // A test build never starts an engine through the OS: its engine is the test's.
  ...(bundledEngine !== undefined && !(typeof __MOSS_TEST_BUILD__ === "string") ? { launcher: { start: async () => ({ ok: await startEngine(), code: null }) } } : {}),
  log,
  onConnected: (client, hello) => connected(client, hello),
  // Ahead of the engine: only the release door is open; MOSS asks for its own release to be brought in, from its own bundle.
  onAhead: async (client) => {
    await client.request("events.subscribe", { areas: ["release"] }, 10_000).catch(() => undefined);
    await bringWatch.start(release, ownBundle());
  },
  onState: (s) => stateChanged(s),
  onStep: (step, ms) => startClock.took(`connection ${step}`, ms),
  onEngineQuit: (reason) => {
    log(`the engine asked MOSS to leave (${reason})`);
    ways.exit();
  },
});
connection.onNotification((method, params) => {
  if (method === CORE_EVENT_NOTIFICATION && (params as { type?: unknown } | null)?.type === "release_changed") releaseChanged(params);
  engine.notification(method, params);
});

/** A `release_changed` event: a newer app brings its engine, so this MOSS (older, already open) updates itself; or, for the
 *  MOSS that brings it, the counts of what it waits for. */
function releaseChanged(params: unknown): void {
  const parsed = ReleaseChangedEvent.safeParse(params);
  if (!parsed.success) return;
  releaseEvent(release, parsed.data);
}

/** What the window's banner says: the release notice when one is up (in the connection banner while MOSS isn't connected, as
 *  a notice while it is), else the connection's own state. */
function showConnection(s: ConnectionState): void {
  if (s.kind === "connected") {
    engine.setReleaseNotice(releaseNow === undefined ? undefined : releaseBanner(releaseNow).reason);
    return;
  }
  engine.setReleaseNotice(undefined);
  if (releaseNow !== undefined) {
    const b = releaseBanner(releaseNow);
    engine.setConnection(b.kind, b.reason, undefined, releaseCard(releaseNow));
  } else if (s.kind === "ahead") engine.setConnection("connecting", windowText("moss.bots.pages.ahead", { release }), undefined, releaseCard({ kind: "switching", incoming: release }));
  else if (s.kind === "behind") engine.setConnection(s.kind, windowText("moss.bots.pages.behind", { version: s.needs }), undefined, releaseCard({ kind: "cannot", needs: s.needs }));
  else engine.setConnection(s.kind, "reason" in s ? s.reason : undefined);
}

/** The line of an update that waits for the person's press alone (`updateLine`). */
function showUpdate(): void {
  engine.setUpdate(updateLine(releaseNow, installs.stand, installs.ready, wentBack.from));
}

/** The person's choice a release notice offers ("Switch now", "Try again"): a sheet on MOSS's window. Never in a headless run. */
async function offerReleaseChoice(n: ReleaseNotice | undefined): Promise<void> {
  const choice = releaseChoice(n);
  if (choice === undefined || headless || mainWindow === undefined || mainWindow.isDestroyed()) return;
  const r = await dialog.showMessageBox(mainWindow, { type: "question", message: choice.message, detail: choice.detail, buttons: choice.buttons, defaultId: 1, cancelId: 1 });
  if (r.response !== 0 || releaseChoice(releaseNow)?.act !== choice.act) return;
  if (choice.act === "switch") await bringWatch.switchNow();
  else await bringWatch.retry();
}
/** A bot's conversation the engine asked this window to show, held until the window's page has asked for it. */
let pendingShow: ShowWhat | undefined;
/** The app menu's and Ctrl+,'s Settings: the window shows the settings page (a window already open is told; a new one reads it at load). */
let lastLanguage: string | undefined;
function menuLanguage(language: string | undefined): void {
  const lang = language ?? app.getPreferredSystemLanguages()[0] ?? app.getLocale();
  if (lang === lastLanguage) return;
  lastLanguage = lang;
  setWindowStrings({ lang, strings: /^ja(?:-|$)/i.test(lang) ? japanese.strings : {} });
  const menu = appMenuTemplate({ platform: process.platform, productName: identity.productName, openSettings: showSettings, quit: () => app.quit() });
  Menu.setApplicationMenu(menu === null ? null : Menu.buildFromTemplate(menu));
}

function showSettings(section?: string, item?: string): void {
  showInWindow({ page: "settings", ...(section !== undefined ? { section } : {}), ...(item !== undefined ? { item } : {}) });
}
function showInWindow(what: ShowWhat): void {
  const open = mainWindow !== undefined && !mainWindow.isDestroyed();
  if (!open) pendingShow = what;
  if (!headless) void openWindow();
  if (open) { if (!headless) { mainWindow!.show(); mainWindow!.focus(); } mainWindow!.webContents.send("moss:show", what); }
}
/** What waits for a window that isn't there yet, or whose page hasn't asked (`moss:show-pending`). */
let handedWaits: { bot: string; items: readonly Taken[]; why?: string } | undefined;
let pageAsked = false;
/** Brings what main has for the message to a bot into its message box, unsent: the window opens that bot first. */
function handTo(bot: string, items: readonly Taken[], why?: string): void {
  if (mainWindow === undefined || mainWindow.isDestroyed() || !pageAsked) { handedWaits = { bot, items, ...(why !== undefined ? { why } : {}) }; return; }
  mainWindow.webContents.send("moss:handed", bot, items, why);
}
/** Files opened with MOSS or dropped on its icon, until it is known which bot was chosen last. */
let openedWaiting: string[] = [];
let lastBot: string | undefined;
let mayOpen = false;
const openedPaths = new OpenedPaths((paths) => { openedWaiting.push(...paths); placeOpened(); });
function placeOpened(): void {
  if (openedWaiting.length === 0 || headless || !mayOpen) return;
  // The page says which bot it shows (`moss:showing`); that brings us back here.
  void openWindow();
  if (lastBot === undefined || !engine.hasBot(lastBot)) return;
  const { files, folders } = sorted(openedWaiting.splice(0));
  if (files.length === 0 && folders.length === 0) return;
  handTo(lastBot, files.slice(0, STORE_FILES_MAX).flatMap((path) => { const t = attachments.take(path); return t === undefined ? [] : [t]; }),
    folders.length > 0 ? windowText("moss.bots.pages.folder") : undefined);
}
/** The menu on MOSS's icon: the Mac's Dock menu, Windows' tasks. Its lines only open a bot, or the panel a new one is made in. */
const iconMenu = new IconMenu({
  platform: process.platform, get createWords() { return windowText("moss.bots.newBot"); }, flags: MOSS_ICON_FLAGS, ...(app.isPackaged ? { program: process.execPath } : {}),
  setDock: (items) => app.dock?.setMenu(Menu.buildFromTemplate(items)),
  setTasks: (tasks) => { app.setUserTasks(tasks); },
  go: (ask) => showInWindow(askedPlace(ask)),
  log,
});
/** A bot that isn't there (any more) leaves the window at the one it shows. */
const askedPlace = (ask: IconAsk): ShowWhat => ("create" in ask ? { page: "new-bot" } : { bot: ask.open });
// Only the app handles the pairing code or the sign-in link. Neither is a tool result.
connection.handle("app.window.aside", (params) => {
  const { points } = APP_METHODS.appWindowAside.params.parse(params), small = smallWindow, win = mainWindow;
  return answerAside({ points, platform: process.platform, windows: small === undefined || win === undefined ? [] : [{ small, sourceId: () => win.getMediaSourceId() }], scaled: (at) => screen.screenToDipPoint(at) });
});
connection.handle("app.setupStep", async (params) => {
  const p = params as { bot: string; provider?: string; index?: number };
  if (!engine.hasBot(p.bot) || headless) return { ok: false };
  if (!p.provider) return { ok: (await engine.pairBegin(p.bot)).ok };
  const result = await engine.signIn(p.provider, p.index ?? 0);
  if ("ok" in result) return { ok: false };
  if (result.authorizeUrl) {
    if (!result.authorizeUrl.startsWith("https://")) return { ok: false };
    await shell.openExternal(result.authorizeUrl);
  }
  return { ok: true, state: result.state };
});
// What this window keeps itself, read and set for MOSS's settings tools (the engine checked who asks): the bot in the menu bar, its
// shortcut's letter, and the app's icon. The same switches as Settings' own.
connection.handle("app.windowSettings", (params) => answerWindowSettings({
  menu: () => menuPanel?.settings, setMenu: (enabled, shortcut) => { menuPanel?.configure(enabled, shortcut); },
  icon: () => loadedAppIconChoice(), setIcon: (choice) => { wearAppIcon(choice); },
}, params));
connection.handle("app.show", async (params) => {
  // `what` (spec revision 20, §9.5): a bot's conversation opens in the window (MOSS's own place for a bot); a place MOSS has none
  // for stays what it was, the window shown. A bot MOSS doesn't have is refused with words, never guessed (the engine says so).
  const what = (params !== null && typeof params === "object" ? (params as { what?: unknown }).what : undefined) as { kind?: unknown; bot?: unknown } | undefined;
  if (what?.kind === "bot") {
    const bot = typeof what.bot === "string" && what.bot.length <= 128 ? what.bot : undefined;
    if (bot === undefined) throw new Error("which bot?");
    // A copy MOSS has just started has not heard its bots yet: wait for them a little.
    for (let waited = 0; !engine.hasBot(bot) && waited < 10_000; waited += 200) await new Promise((r) => setTimeout(r, 200));
    if (!engine.hasBot(bot)) throw new Error("MOSS has no bot by that id");
    pendingShow = { bot };
    if (!headless) void openWindow();
    if (mainWindow !== undefined && !mainWindow.isDestroyed()) mainWindow.webContents.send("moss:show", { bot });
    return { ok: true };
  }
  const place = what as { kind?: unknown; section?: unknown; item?: unknown } | undefined;
  if (place?.kind === "settings") {
    const words = (v: unknown): string | undefined => (typeof v === "string" && v.length <= 256 ? v : undefined);
    showSettings(words(place.section), words(place.item));
    return { ok: true };
  }
  // A page in the person's own browser (a connector's sign-in, after their yes): https only, and no window with it.
  const page = what as { kind?: unknown; url?: unknown } | undefined;
  if (page?.kind === "url") {
    if (typeof page.url !== "string" || !URL.canParse(page.url) || new URL(page.url).protocol !== "https:") throw new Error("not a page MOSS opens");
    if (!headless) await shell.openExternal(page.url);
    return { ok: true };
  }
  if (!headless) void openWindow();
  return { ok: true };
});

async function connected(client: DaemonClient, hello: MossHelloResult): Promise<void> {
  startClock.at("connected");
  // On the engine's release: whatever a release switch waited for is done.
  bringWatch.done();
  device = hello.device;
  engine.setConnection("connected", undefined, hello.release?.engine);
  presence.connected(client);
  answerKey.reset();
  void answerKey.register(client, hello.device, () => connection.client === client);
  void recordInstall(client);
  await engine.attach(client);
  startClock.at("engine attached");
  pushPresence();
}

function stateChanged(s: ConnectionState): void {
  log(`connection: ${s.kind}`);
  startClock.at(`connection ${s.kind}`);
  // What the placement read at launch is for the first start only: once an engine answered (connected, ahead or behind: an update's
  // engine swap comes through the last two), a later start asks the OS afresh.
  if (engineAnswered(s.kind)) { adoptedStatus.clear(); adoptedStart.clear(); }
  if (s.kind !== "connected") presence.disconnected();
  // Through a release switch the engine goes away and the new one comes up (BringWatch watches it).
  bringWatch.connection(s.kind === "connected" || s.kind === "ahead" || s.kind === "behind");
  // Behind the engine: MOSS updates itself before it connects (ReleaseCatchUp: check, download, install and relaunch).
  if (s.kind === "behind") catchUp.start(s.needs);
  if (s.kind === "connected") engine.setConnection("connected");
  // An "Erase everything" ran before this engine's start: its result, which the engine left inside the home, shown once
  // in the app's own words (erase-outcome.ts), with a window to show it over.
  if (s.kind === "connected" && !headless && mainWindow) {
    const erased = takeEraseResult(home);
    if (erased) void dialog.showMessageBox(mainWindow, { type: erased.ok ? "info" : "warning", message: erased.message, detail: erased.detail });
  }
  showConnection(s);
}

/** Where this copy of MOSS is (§3.1 "Where the copies are found"): written under the home before the first dial (install-record.ts;
 *  the engine reads it when this app, ahead of it, asks `release.bring`), and again through the engine once connected
 *  (`release.record`, lane RL's: the engine checks the program is this connection's own). */
function ownBundle(): string {
  return bundlePathOf({ packaged: app.isPackaged, platform: process.platform, resourcesPath: process.resourcesPath, execPath: process.execPath, appPath: app.getAppPath(), env: process.env });
}
const carriesEngine = (): boolean => locateEngine({ env: {}, packaged: app.isPackaged, resourcesPath: process.resourcesPath }) !== undefined;
/** Whether this copy carries the background host (its helper in the bundle): the engine starts the host from the newest record
 *  that carries one, so with only MOSS installed the host still runs. */
const ownHost = (): boolean => app.isPackaged && carriesHost(runningFolderOf({ packaged: app.isPackaged, platform: process.platform, resourcesPath: process.resourcesPath, execPath: process.execPath, appPath: app.getAppPath() }), profile, process.platform);
async function recordInstall(client: DaemonClient): Promise<void> {
  await client.request("release.record", { program: "moss", bundlePath: ownBundle(), release, carries: { engine: carriesEngine(), host: ownHost() } }, 10_000)
    .then(() => log("release: this copy of MOSS is recorded"))
    .catch((err: unknown) => log(`release: not recorded (${err instanceof Error ? err.message.slice(0, 120) : "refused"})`));
}

// -------------------------------------------------------------------------------------------------
// The window
// -------------------------------------------------------------------------------------------------

function windowFiles(): string {
  return join(here, "..", "renderer", "window");
}

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
const COMMON_HEADERS = {
  "Cross-Origin-Embedder-Policy": "credentialless",
  "Cross-Origin-Resource-Policy": "cross-origin",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), usb=(), serial=(), hid=(), bluetooth=(), display-capture=(), clipboard-read=()",
};
/** Media from the Library's object URLs or a file tab's temporary grant. */
const WINDOW_CSP = [
  "default-src 'none'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data:", "font-src 'self'", "media-src 'self' blob:",
  `frame-src ${SEALED_SCHEME}: ${PAGE_SCHEME}: ${EDITOR_SCHEME}: ${FIGURE_SCHEME}:`, "connect-src 'none'", "form-action 'none'", "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'",
].join("; ");
const SEALED_CSP = [
  "default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'", "img-src 'self' data:", "connect-src 'none'",
  `frame-ancestors ${APP_SCHEME}:`, "form-action 'none'", "object-src 'none'", "base-uri 'none'",
].join("; ");

async function hardenSession(ses: Session): Promise<void> {
  pageAnswers.watch(ses);
  // MOSS's thin scroll bars on every OS but macOS (scroll-bars.ts): the window's sealed card pages carry them as the window does.
  SEALED_BARS.on = thinBarsOn(process.platform);
  ses.setSpellCheckerEnabled(false);
  if (process.platform !== "darwin") {
    ses.setSpellCheckerLanguages([]);
    ses.setSpellCheckerDictionaryDownloadURL("http://127.0.0.1:9/");
  }
  // Every permission is refused but one: a Copy in the window's own page (press.ts `copyAllowed`).
  const mayCopy = (wc: Electron.WebContents | null, permission: string, details: { isMainFrame: boolean; requestingUrl?: string }): boolean => {
    const id = wc === null ? undefined : BrowserWindow.fromWebContents(wc)?.id;
    return copyAllowed({ permission, isMainFrame: details.isMainFrame, requestingUrl: details.requestingUrl, pressed: id !== undefined && record.pressedWithin(id, COPY_PRESS_MS) }, APP_SCHEME);
  };
  ses.setPermissionRequestHandler((wc, permission, callback, details) => callback(mayCopy(wc, permission, details)));
  ses.setPermissionCheckHandler((wc, permission, _origin, details) => mayCopy(wc, permission, details));
  ses.on("will-download", (e) => e.preventDefault());
  await ses.setProxy({ mode: "direct" });
  ses.webRequest.onBeforeRequest((details, callback) => {
    const ok = details.url.startsWith(`${APP_SCHEME}://`) || details.url.startsWith(`${SEALED_SCHEME}://`) || details.url.startsWith("data:") || details.url.startsWith("devtools:")
      || (details.resourceType === "media" && details.url.startsWith(`blob:${APP_SCHEME}://app/`))
      || details.url.startsWith(EDITOR_SCHEME + "://") || details.url.startsWith(FIGURE_SCHEME + "://")
      || (details.url.startsWith("blob:moss-figure://") && figures.has(details.frame?.url ?? ""))
      || (details.url.startsWith("blob:moss-editor://") && editors.has(details.frame?.url ?? ""))
      || pageFrames.has(details.url) || pageFrames.allows(details.url, details.frame)
      || filePreviews.pages.has(details.url) || filePreviews.pages.allows(details.url, details.frame);
    if (!ok) log(`window: refused a request off MOSS's own schemes (${details.url.split(":")[0]})`);
    callback({ cancel: !ok });
  });
  ses.protocol.handle(APP_SCHEME, (request) => {
    const url = new URL(request.url);
    if (url.host !== "app") return new Response("not found", { status: 404, headers: COMMON_HEADERS });
    const media = filePreviews.serve(request, COMMON_HEADERS);
    if (media !== undefined) return media;
    const rel = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname.slice(1));
    const root = windowFiles();
    const file = normalize(join(root, rel));
    if (!file.startsWith(root + sep) || !existsSync(file)) return new Response("not found", { status: 404, headers: COMMON_HEADERS });
    const type = TYPES[extname(file)] ?? "application/octet-stream";
    return new Response(readFileSync(file), { headers: { ...COMMON_HEADERS, "Content-Type": type, ...(type.startsWith("text/html") ? { "Content-Security-Policy": WINDOW_CSP, "Cross-Origin-Opener-Policy": "same-origin" } : {}) } });
  });
  ses.protocol.handle(FIGURE_SCHEME, request => figures.serve(request, COMMON_HEADERS));
  ses.protocol.handle(EDITOR_SCHEME, request => editors.serve(request, COMMON_HEADERS));
  ses.protocol.handle(PAGE_SCHEME, (request) => (filePreviews.pages.has(request.url) ? filePreviews.pages : pageFrames).serve(request.url));
  ses.protocol.handle(SEALED_SCHEME, async (request) => {
    const url = new URL(request.url);
    const token = url.searchParams.get("token");
    if (url.host !== "card" || token === null || token === "" || token.length > 128) return new Response("forbidden", { status: 403, headers: COMMON_HEADERS });
    const serving = sealed.serve(token);
    if (serving === undefined || serving.element !== OWN_ELEMENT) {
      log("sealed: refusing a sealed load (no channel)");
      return new Response("forbidden", { status: 403, headers: COMMON_HEADERS });
    }
    const card = serving.card;
    const bot = card.bot !== undefined ? engine.view().bots.find((b) => b.id === card.bot) : undefined, botName = bot?.name, stands = cardStands.get(token);
    const summary = summarizeCard(card, botName, app.getPath("home"));
    const always = alwaysSentence(card, botName, app.getPath("home"));
    const access = shortAccessCardOf(card);
    if (access !== undefined) await Promise.all([engine.appIcons.ready(card), sealed.unlocks.ready(card)]);
    const unlock = sealed.unlocks.fieldOf(card.id);
    const icon = access === undefined ? undefined : engine.appIcons.of(card);
    const html = ownCardPage({
      language: lastLanguage, kind: card.kind,
      cardId: card.id, token, origin: card.origin, issuedAt: card.issuedAt, expiresAt: card.expiresAt, fields: card.fields, options: card.options, computer: card.computer,
      ...(card.children !== undefined ? { children: sealed.childrenOf(card)! } : {}), ...(card.say !== undefined ? { say: card.say } : {}),
      ...(summary !== undefined ? { summary } : {}), ...(always !== undefined ? { always } : {}), ...(access !== undefined ? { access } : {}), ...(icon !== undefined ? { icon } : {}), ...(unlock !== undefined ? { unlock } : {}),
      ...(card.pluginId !== undefined ? { who: { pluginId: card.pluginId } } : botName !== undefined ? { who: { bot: botName } } : {}),
      // A connector's OK names no plugin: it has no files to review.
      ...((card.kind === "plugin-ok" && card.pluginId !== undefined) || (card.kind === "change" && card.change === "plugin-update") ? { reviewable: true } : {}),
      ...(card.kind === "change" && (card.change === "local-model" || card.change === "default-model") ? { sentence: true } : {}),
      // The engine's card about MOSS's own new key: MOSS can't answer it, so it offers no button and says where it is answered.
      ...(isOwnKeyCard(card, answerKey.state) ? { notHere: saidWords(OWN_KEY_CARD_WORDS) } : {}),
      ...(stands !== undefined ? { stands } : {}), answers: answerColours(bot),
    });
    return new Response(html, { headers: { ...COMMON_HEADERS, "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": SEALED_CSP } });
  });
}

let windowSession: Session | undefined;
/** What is behind the window's page (window-plan.ts): the page reads it (sync, at its start) and is told when it changes. */
let windowMaterial: Material = "none";

/** The window goes small in a corner while the bot it shows works with this computer's screen, and comes back as it was (small-window.ts). */
let smallWindow: SmallWindow | undefined;
function followScreenUse(): void {
  smallWindow?.follow(useShown(engine.screenUses, "bot" in showing ? { bot: showing.bot } : {}));
}

function windowBar() {
  const contrast = process.platform === "win32" && nativeTheme.inForcedColorsMode
    ? { solid: systemPreferences.getColor("window"), symbol: systemPreferences.getColor("window-text") } : undefined;
  return titleBar({ platform: process.platform, wayland: linuxSession(process.env) === "wayland", material: windowMaterial, dark: nativeTheme.shouldUseDarkColors, contrast });
}

async function openWindow(): Promise<BrowserWindow> {
  if (mainWindow !== undefined && !mainWindow.isDestroyed()) {
    if (!headless) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.show(); mainWindow.focus(); }
    return mainWindow;
  }
  windowSession ??= session.fromPartition(WINDOW_PARTITION);
  if (!headless && !themeHeard) nativeTheme.themeSource = readLastLook(app.getPath("userData"));
  // A test-marked headless run draws offscreen (a never-shown window paints nothing, and a card's visibility reading would
  // never say it shows); a real headless run is never one a person presses in.
  // On CI's virtual display it is a real, visible window instead, as a person's is (xvfb-visible.ts): the offscreen path stops drawing there now and then.
  const measured = args.render !== undefined || args.smoke !== undefined || args.idleMeasure !== undefined;
  const onXvfb = typeof __MOSS_TEST_BUILD__ === "string" && headless && !measured
    ? visibleOnXvfb({ platform: process.platform, env: process.env, server: () => xServerNow() })
    : { on: false, line: undefined as string | undefined };
  if (onXvfb.line !== undefined) log(onXvfb.line);
  const offscreen = measured || ((typeof __MOSS_TEST_BUILD__ === "string") && headless && !onXvfb.on);
  // A supported visible window has the system material behind its page (the test build's glass seam stands one in, below).
  const material = materialOf({ platform: process.platform, headless, offscreen, release: osRelease() });
  windowMaterial = material;
  const win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 640, minHeight: 480, show: false, title: devCopyTitle(identity.productName, devCopy),
    // Below MOSS Code's window there, which stands in the screen's middle at the same size: a window that is covered whole stops drawing the parts of its page that run in
    // other processes (a card's buttons, a plugin's panel), and with no window manager nothing brings it up again.
    ...(onXvfb.on ? { x: 0, y: 160 } : {}),
    ...materialOptions(material, nativeTheme.shouldUseDarkColors ? "#000000" : "#FFFFFF"),
    ...windowBar(),
    ...(headless ? { skipTaskbar: true, focusable: false } : {}),
    webPreferences: {
      preload: join(here, "preload.cjs"), session: windowSession, sandbox: true, contextIsolation: true, nodeIntegration: false,
      ...(linuxSession(process.env) === "wayland" ? { additionalArguments: ["--moss-system-frame"] } : {}),
      nodeIntegrationInSubFrames: true, nodeIntegrationInWorker: false, webSecurity: true, allowRunningInsecureContent: false, webviewTag: false,
      spellcheck: false, navigateOnDragDrop: false, safeDialogs: true, autoplayPolicy: "user-gesture-required",
      backgroundThrottling: !headless, ...(offscreen ? { offscreen: args.renderScale === 2 ? { deviceScaleFactor: 2 } : true } : {}),
    },
  });
  leavingEditors = false;
  mainWindow = win;
  pageAsked = false;
  const small = smallWindow = new SmallWindow(win, {
    platform: process.platform, area: (b) => screen.getDisplayMatching(b).workArea,
    tell: (on) => { log(`window: ${on ? "small while a bot works with the screen" : "at its own size again"}`); engine.setSmall(on); },
    leftFullScreen: (then) => { win.once("leave-full-screen", then); }, shown: () => headless || win.isVisible(),
  });
  win.once("closed", () => { small.closed(); if (smallWindow === small) { smallWindow = undefined; engine.setSmall(false); } });
  // One that comes out of the Dock, or is shown again, while the bot still works.
  for (const ev of ["restore", "show"] as const) win.on(ev as "show", followScreenUse);
  wireWindow(win, false);
  win.once("ready-to-show", () => {
    startClock.at("window ready to show");
    if (!headless) win.show();
    else if (onXvfb.on) win.showInactive();
  });
  // A headless run puts nothing on the screen: should anything ever show this window, it says so (the tests look for it).
  win.on("show", () => { if (headless && !onXvfb.on) log("window: shown while headless"); });
  if (devIcon.window !== undefined) win.setIcon(join(app.getAppPath(), devIcon.window));
  else applyAppIcon();
  // The dev copy says which commit it runs (the title bar draws no title on macOS): its title kept (no line drawn in the window: the owner, 2026-12-20, "remove this bottom strip").
  if (devCopy?.mark !== undefined) {
    win.on("page-title-updated", (event) => event.preventDefault());
  }
  await win.loadURL(`${APP_SCHEME}://app/index.html`);
  return win;
}

let leavingEditors = false;
/** `again`: what was asked for, once the person said that the changes may go and the editors let their copies of them go. */
function leaveEditors(win: BrowserWindow | undefined, again: () => void): boolean {
  if (!win || win.isDestroyed() || !editors.dirty || leavingEditors) return true;
  const leave = dialog.showMessageBoxSync(win, {
    type: "question", message: windowText("moss.bots.editor.discard"),
    buttons: [windowText("moss.bots.editor.stay"), windowText("moss.bots.editor.discardButton")], defaultId: 0, cancelId: 0,
  }) === 1;
  if (leave) {
    leavingEditors = true;
    void editors.letGo().then(again);
  }
  return false;
}

function wireWindow(win: BrowserWindow, panel: boolean): void {
  const id = win.id;
  win.webContents.on("console-message", (event) => {
    if (event.frame === win.webContents.mainFrame && REPLY_FAILURE.test(event.message)) log(event.message);
    // Why a bot's character isn't drawn: the page shows its face then and says nothing.
    if (event.level === "error" && event.frame !== null && event.frame !== undefined) figures.trouble(event.frame.url, event.message);
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.webContents.on("will-frame-navigate", (e) => {
    if (e.frame && filePreviews.pages.has(e.frame.url)) {
      if (e.url !== e.frame.url) e.preventDefault();
      return;
    }
    if (!e.url.startsWith(`${APP_SCHEME}://app/`) && !e.url.startsWith(`${SEALED_SCHEME}://card/`) && !editors.has(e.url) && !figures.has(e.url) && !pageFrames.has(e.url) && !filePreviews.pages.has(e.url)) e.preventDefault();
  });
  // The press record: what MOSS's main process saw come to its window (§5.5), never a page's word.
  win.webContents.on("before-mouse-event", (_event, mouse) => {
    if (mouse.type !== "mouseDown" || (panel && !menuPanel?.settled)) return;
    presence.input();
    // A window point (press.ts windowPointOf): the screen point less the window's content origin.
    const point = windowPointOf(mouse, win.getContentBounds());
    record.mouseDown(id, point);
    // A press over a sealed button that no sealed page hears is told to press again (sealed-miss.ts); only while a card waits.
    if (sealed.anyPending()) {
      missWatch.down(id, point);
      setTimeout(() => void noticeMissedPress(win, id), MISS_BOUND_MS + 30).unref?.();
    }
  });
  win.webContents.on("before-input-event", (event, input) => {
    if (input.type === "keyDown" && !input.isAutoRepeat) presence.input();
    if (panel && closesMenuPanel(input)) { event.preventDefault(); menuPanel?.close(); return; }
    if (runAppShortcut(input, process.platform, { quit: () => app.quit(), closeWindow: () => { if (!panel && fileInFront) win.webContents.send("moss:close-file"); else win.close(); }, settings: showSettings })) { event.preventDefault(); return; }
    if (isTalkKey(input) || (talk.holding && input.type === "keyUp" && input.code === "Space")) {
      // The talk key belongs to MOSS's main process: it reads the key here and never prevents it (Chromium would then drop
      // the key's release, and the hold would never end); the preload keeps it from every page (preload.ts).
      if (input.type === "keyDown" && !input.isAutoRepeat) talk.down("key", panel ? menuBot : "bot" in showing && engine.hasBot(showing.bot) ? showing.bot : undefined);
      else if (input.type === "keyUp") talk.up();
      return;
    }
    if (input.type === "keyDown" && !input.isAutoRepeat) record.keyDown(id, frameKey(win.webContents.focusedFrame));
  });
  for (const e of ["focus", "blur", "show", "hide", "minimize", "restore"] as const) win.on(e as "focus", () => { if (e === "blur" || e === "hide" || e === "minimize") talk.cancel(); pushPresence(); });
  windowPause.register(id, { shown: headless || win.isVisible(), minimized: win.isMinimized(), push: (paused) => pushWindowPaused(win, paused), rest: (resting) => pushWindowPaused(win, resting, WINDOW_RESTING_CHANNEL) });
  win.on("show", () => windowPause.setShown(id, true));
  if (panel) win.on("focus", () => { if (menuBot) engine.markRead(menuBot, Date.now()); });
  win.on("hide", () => windowPause.setShown(id, false));
  win.on("minimize", () => windowPause.setMinimized(id, true));
  win.on("restore", () => windowPause.setMinimized(id, false));
  win.webContents.on("did-frame-finish-load", (_ev, _isMain, pid, rid) => {
    const f = webFrameMain.fromId(pid, rid);
    if (f !== undefined && !f.detached) { f.send(WINDOW_PAUSED_CHANNEL, windowPause.isPaused(id)); if (windowPause.isResting(id)) f.send(WINDOW_RESTING_CHANNEL, true); }
  });
  if (!panel) win.on("close", event => {
    if (!leaveEditors(win, () => { if (!win.isDestroyed()) win.close(); })) event.preventDefault();
  });
  win.on("closed", () => {
    if (!panel) { editors.clear(); figures.clear(); }
    windowPause.unregister(id);
    sealed.forgetWindow(id);
    if (panel) {
      record.forget(id);
      talk.cancel();
      menuBot = undefined;
      pushPresence();
      return;
    }
    // The person left with a bot's tab in hand: it is given back, so the bot is told and isn't left waiting.
    void takeOver.releaseAll();
    void remoteScreens.stopAll();
    record.forget(id);
    talk.cancel();
    if (mainWindow === win) { mainWindow = undefined; filePreviews = new FilePreviews(); }
    pushPresence();
  });
}

function frameKey(f: WebFrameMain | null | undefined): string | undefined {
  return f === null || f === undefined || f.detached ? undefined : `${f.processId}:${f.routingId}`;
}

/** The test build's glass seam (a test-marked headless run only; compiled out of a real build): the file `MOSS_TEST_GLASS`
 *  names says `on` or anything else, read every 250 ms. While `on` the offscreen window has the clear backing a window with
 *  a material has and its page is told it has one, so an acceptance row can paint a colour under the page and look at what
 *  the list and the bars do with it. Off (no file, or anything else) it is the solid window every other row measures. */
function startGlassSeam(): void {
  if (typeof __MOSS_TEST_BUILD__ === "string" && headless && process.env.MOSS_TEST_GLASS) {
    const file = process.env.MOSS_TEST_GLASS;
    const follow = (): void => {
      let word = "";
      try { word = readFileSync(file, "utf8").trim(); } catch { /* not written yet */ }
      const on = word === "on";
      const w = mainWindow;
      if (w === undefined || w.isDestroyed()) return;
      const next: Material = on ? "vibrancy" : "none";
      if (next === windowMaterial) return;
      windowMaterial = next;
      w.setBackgroundColor(on ? CLEAR_BACKING : nativeTheme.shouldUseDarkColors ? "#000000" : "#FFFFFF");
      w.webContents.send("moss:material", next);
    };
    watchFile(file, { interval: 250 }, follow);
  }
}

/** Until the engine says the look, a window opens in the last one it said (last-look.ts). */
let themeHeard = false;
/** The person's look on this window: the window's colour scheme (its `prefers-color-scheme`, which window.css follows) and
 *  the backing drawn behind it match. The test build's seam, when it is on, decides instead. */
function applyTheme(theme: "light" | "dark" | "system"): void {
  themeHeard = true;
  if (!headless) keepLastLook(app.getPath("userData"), theme);
  if (appearanceSeamOn() || (typeof __MOSS_TEST_BUILD__ === "string" && renderTheme.held !== undefined)) return;
  nativeTheme.themeSource = theme;
  const w = mainWindow;
  if (w !== undefined && !w.isDestroyed() && windowMaterial === "none") w.setBackgroundColor(nativeTheme.shouldUseDarkColors ? "#000000" : "#FFFFFF");
}

function appearanceSeamOn(): boolean {
  return typeof __MOSS_TEST_BUILD__ === "string" && headless && process.env.MOSS_TEST_APPEARANCE_FILE !== undefined && process.env.MOSS_TEST_APPEARANCE_FILE !== "";
}

/** The test build's appearance seam (as MOSS Code's): the file `MOSS_TEST_APPEARANCE_FILE` names says `dark` or `light`, read
 *  every 250 ms, and this process's theme follows it (never the OS's); anything else lets the system's choice back. */
function startAppearanceSeam(): void {
  if (typeof __MOSS_TEST_BUILD__ === "string" && headless && process.env.MOSS_TEST_APPEARANCE_FILE) {
    const file = process.env.MOSS_TEST_APPEARANCE_FILE;
    const follow = (): void => {
      let word = "";
      try { word = readFileSync(file, "utf8").trim(); } catch { /* not written yet */ }
      nativeTheme.themeSource = word === "dark" || word === "light" ? word : "system";
    };
    follow();
    watchFile(file, { interval: 250 }, follow);
  }
}

/** The test build may say the window is in front while headless (the renders and the UI test place cards in it). */
const testFront = (typeof __MOSS_TEST_BUILD__ === "string") && process.env.MOSS_TEST_FRONT === "1";
/** A test-marked headless run's stand-in for the window coming to the front and going behind (a headless window is never
 *  the focused one): the file `MOSS_TEST_MAIN_FRONT_FILE` names holds `front` or `back`, read every 100 ms; each change
 *  is reported to the router at once. Compiled out of a real build (the label is tested inline). */
let testFrontSeam: boolean | undefined;
function startFrontSeam(): void {
  if (typeof __MOSS_TEST_BUILD__ === "string" && headless && process.env.MOSS_TEST_MAIN_FRONT_FILE) {
    const file = process.env.MOSS_TEST_MAIN_FRONT_FILE;
    setInterval(() => {
      let word = "";
      try { word = readFileSync(file, "utf8").trim(); } catch { return; }
      const next = word === "front" ? true : word === "back" ? false : undefined;
      if (next === undefined || next === testFrontSeam) return;
      testFrontSeam = next;
      log(`window: the test seam says MOSS's window is ${next ? "in front" : "not in front"}`);
      if (!next) talk.cancel();
      pushPresence();
    }, 100).unref?.();
  }
}

function standing(windowId: number): { window: string; visible: boolean; focused: boolean; minimized: boolean } | undefined {
  const panel = menuPanel?.window;
  if (panel?.id === windowId && !menuPanel?.settled) return undefined;
  const w = panel?.id === windowId ? panel : mainWindow;
  if (w === undefined || w.isDestroyed() || w.id !== windowId) return undefined;
  if (testFrontSeam !== undefined) return { window: MAIN_WINDOW_ID, visible: true, focused: testFrontSeam, minimized: false };
  if (testFront) return { window: MAIN_WINDOW_ID, visible: true, focused: true, minimized: false };
  return { window: MAIN_WINDOW_ID, visible: w.isVisible(), focused: w.isFocused(), minimized: w.isMinimized() };
}

function pushPresence(): void {
  const panel = menuPanel?.window;
  if (panel && !panel.isDestroyed() && panel.isFocused() && panel.isVisible()) {
    presence.update({ focused: true, visible: true, showing: menuBot && engine.hasBot(menuBot) ? { kind: "bot", id: menuBot } : null });
    return;
  }
  const w = mainWindow;
  if (w === undefined || w.isDestroyed()) return presence.update(undefined);
  const s = standing(w.id)!;
  const shows = "bot" in showing && engine.hasBot(showing.bot) ? { kind: "bot" as const, id: showing.bot } : null;
  presence.update({ focused: s.focused && s.visible && !s.minimized, visible: s.visible && !s.minimized, showing: shows });
}

// -------------------------------------------------------------------------------------------------
// The window's bridge: a fixed list of calls, each from MOSS's own page alone
// -------------------------------------------------------------------------------------------------

/** The sender must be MOSS's own page: its window's top frame, on its own scheme. */
function fromPage(event: IpcMainEvent | IpcMainInvokeEvent): BrowserWindow | undefined {
  const w = senderWindow(event);
  const f = event.senderFrame;
  if (w === undefined || w.isDestroyed() || event.sender !== w.webContents || f === null || f.detached) return undefined;
  if (f !== w.webContents.mainFrame || !f.url.startsWith(`${APP_SCHEME}://app/`)) return undefined;
  return w;
}

/** What the person picked or dropped for the composer, by id, until sent, removed or its composer goes (attachments.ts). */
const attachments = new PickedAttachments();
/** A small picture of a picked one, for its place in the message box: the system's own thumbnail, else (Linux) the picture made smaller. */
const PICKED_SIDE = 480;
async function smallPicture(path: string): Promise<string | undefined> {
  const image = process.platform === "linux" ? nativeImage.createFromPath(path) : await nativeImage.createThumbnailFromPath(path, { width: PICKED_SIDE, height: PICKED_SIDE });
  return pickedPreview(image);
}
function pickedPreview(image: Electron.NativeImage): string | undefined {
  if (image.isEmpty()) return undefined;
  const { width, height } = image.getSize();
  return (Math.max(width, height) <= PICKED_SIDE ? image : image.resize(width >= height ? { width: PICKED_SIDE } : { height: PICKED_SIDE })).toDataURL();
}
/** A pasted picture too large to send, made smaller: the long edge a model looks at it with. */
function smallerPicture(bytes: Buffer, flat?: boolean): Buffer | undefined {
  const image = nativeImage.createFromBuffer(bytes);
  if (image.isEmpty()) return undefined;
  const { width, height } = image.getSize();
  const side = IMAGE_ATTACH_MAX_LONG_EDGE;
  const sized = Math.max(width, height) <= side ? image : image.resize(width >= height ? { width: side } : { height: side });
  return smallerCopy(bytes, {
    seeThrough: () => { const px = sized.toBitmap(); for (let i = 3; i < px.length; i += 4) if (px[i] !== 255) return true; return false; },
    png: () => sized.toPNG(),
    jpeg: () => sized.toJPEG(85),
  }, flat);
}
const takeAll = async (paths: readonly string[]) => (await Promise.all(paths.map((path) => attachments.takeShown(path, smallPicture)))).filter((t) => t !== undefined);
/** A file's tab is in front of the chat (the window says so): W closes it, not the window. */
let fileInFront = false;
const dragsOut = new DragsOut<Electron.NativeImage>({
  place: async (bot, file) => (await engine.placeOf(bot, file, true)).path,
  icon: (path) => app.getFileIcon(path, { size: "normal" }),
  copies: process.platform === "darwin",
  temp: () => app.getPath("temp"),
});
app.on?.("will-quit", () => dragsOut.end());

/** A table of at most four texts keyed by texts (an answer to a question, keyed by the question's own words), or null. */
function textMap(v: unknown): Record<string, string> | null {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return null;
  const entries = Object.entries(v);
  if (entries.length > 4) return null;
  const out: Record<string, string> = {};
  for (const [k, x] of entries) {
    if (k.length > 2_000 || typeof x !== "string" || x.length > 10_000) return null;
    out[k] = x;
  }
  return out;
}
const str = (v: unknown, max: number): string | undefined => (typeof v === "string" && v.length > 0 && v.length <= max ? v : undefined);

const panelChannels = new Set([
  "view", "menu-draft", "menu-preferences", "menu-action", "conversation", "send", "pick-attachments", "drop-attachments",
  "release-attachments", "mark-read", "talk", "card-frame", "retry", "answer", "skip-question", "stop",
  "open-link", "open-microphone-settings", "open-reply-file",
].map(name => "moss:" + name));

function handle(channel: string, fn: (w: BrowserWindow, a: Record<string, unknown>) => unknown): void {
  ipcMain.handle(channel, (event, a) => {
    const w = fromPage(event);
    if (!w || (w !== mainWindow && !panelChannels.has(channel))) throw new Error("not MOSS's window");
    return fn(w, (a ?? {}) as Record<string, unknown>);
  });
}
function on(channel: string, fn: (w: BrowserWindow, a: Record<string, unknown>) => void): void {
  ipcMain.on(channel, (event, a) => {
    const w = fromPage(event);
    if (w && (w === mainWindow || panelChannels.has(channel))) fn(w, (a ?? {}) as Record<string, unknown>);
  });
}

/** Whether the person just pressed in the page at `src` (a click, or a key while it had the focus): main's own press record of that very frame, never the
 *  page's word. One press pays for one message (MCP Apps' press rule, packages/core/src/mcp-apps/bridge.ts). */
function pressedInPage(w: BrowserWindow, src: string): boolean {
  const frame = w.webContents.mainFrame.framesInSubtree.find((f) => f.url === src), key = frameKey(frame);
  return key !== undefined && record.takeWrite(w.id, key).ok;
}

/** A write the person makes in the window (a send, a new bot, holding the microphone): only right after their own press in
 *  MOSS's page (main's press record, the page's own frame), one write per press. The press's age is counted without the time
 *  this process itself was not running (press.ts `takeWrite`). A refusal leaves one line saying which check refused and by
 *  how many ms; `what` names the write. */
const refusalLines = new LineLimiter();
function pressOf(w: BrowserWindow, what: string): WriteTake {
  const mainFrame = frameKey(w.webContents.mainFrame);
  const r: WriteTake = mainFrame === undefined ? { ok: false, check: "no press seen" } : record.takeWrite(w.id, mainFrame);
  if (r.ok) {
    if (r.stalledMs > 0) log(`press: ${what} taken; the process itself was not running for ${r.stalledMs} ms of the press's age`);
    return r;
  }
  // A test-marked build may stand in for the person's press (the label tested inline, so a real build has none of it).
  if ((typeof __MOSS_TEST_BUILD__ === "string") && process.env.MOSS_TEST_PRESSES === "1") return { ok: true, how: "click", stalledMs: 0 };
  // A frame looping on a refused write can't rotate the log away: five lines per write kind in ten seconds, then the count.
  const said = refusalLines.check(what, String(w.id));
  if (said.ok) log(`${what}: refused by the press check (${r.check}${r.overMs !== undefined ? `, ${r.overMs} ms past its bound` : ""}${r.stalledMs !== undefined && r.stalledMs > 0 ? `; the process itself was not running for ${r.stalledMs} ms` : ""})${said.left > 0 ? ` (${said.left} like it left out)` : ""}`);
  return r;
}
function personPressed(w: BrowserWindow, what = "a write"): boolean {
  return pressOf(w, what).ok;
}

/** The longest a hold's words are waited for: a language's first time may fetch its model. */
const TALK_WRITTEN_MS = 200_000;
/** The system's own page of who may use the microphone; Linux has none. */
const MICROPHONE_SETTINGS = ({ darwin: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone", win32: "ms-settings:privacy-microphone" } as Partial<Record<NodeJS.Platform, string>>)[process.platform];
// What is said of a press made while the last words are still being written down.
const talkWaitLines = () => ({ held: windowText("moss.bots.engine.listeningHold"), "let-go": windowText("moss.bots.engine.listeningAgain") });
const talk: Talk = new Talk(async (held, bot) => {
  const client = connection.client;
  // The active voice plugin's own held command (voice.ts `talkCommandOf`), read from the plugins' declarations.
  const command = engine.talkCommand();
  if (client === undefined || !("command" in command)) { engine.setSpeaking(false); return false; }
  engine.setSpeaking(held === "down");
  try {
    // The hold names its bot: the plugin's handler gives what is said to nobody else.
    // On the release it answers the words, for MOSS to send as his message (`waiting`: still written down, asked again), or why there are none.
    const until = Date.now() + TALK_WRITTEN_MS;
    if (held === "up") engine.talkSaid({ bot, why: windowText("moss.bots.engine.listening") });
    for (;;) {
      const { result } = await client.request<{ result?: { ok?: unknown; why?: unknown; text?: unknown; waiting?: unknown; settings?: unknown } | null }>("command.run", { name: command.command, held, bot }, 12_000);
      if (result?.ok === false) {
        engine.setSpeaking(false);
        if (typeof result.why === "string") engine.talkSaid({ bot, why: result.why.slice(0, 300), ...(result.settings === "voice" || (result.settings === "microphone" && MICROPHONE_SETTINGS !== undefined) ? { settings: result.settings } : {}) });
        else if (held === "up") engine.talkSaid(undefined);
        return false;
      }
      if (held === "down") return true;
      if (result?.waiting === true && Date.now() < until) {
        if (typeof result.why === "string" && !talk.waiting) engine.talkSaid({ bot, why: result.why.slice(0, 300) });
        continue;
      }
      if (held === "cancel") return true;
      const words = typeof result?.text === "string" ? result.text.slice(0, 2_000).trim() : "";
      if (words === "") { engine.talkSaid(undefined); return true; }
      const sent = await engine.send(bot, words, randomUUID());
      // What he said is never lost: it stands in that bot's message box, for him to send.
      engine.talkSaid(sent.ok ? undefined : { bot, why: windowText("moss.bots.pages.wordsInBox", { why: sent.why }), words });
      return sent.ok;
    }
  } catch {
    engine.setSpeaking(false);
    if (held !== "cancel") engine.talkSaid({ bot, why: windowText("moss.bots.engine.again") });
    return false;
  }
}, log, (bot, waited) => {
  if (waited === "over") engine.talkWaitOver(Object.values(talkWaitLines()));
  else engine.talkSaid({ bot, why: talkWaitLines()[waited] });
});

function wireBridge(): void {
  // Text survives an outside click but is never written to preferences or the log. One draft per bot, kept here in
  // main so it outlives a reload of either window's document (the panel's and the main window's composer alike).
  const drafts = new Map<string, string>();
  handle("moss:menu-draft", (w, a) => (w === mainWindow || w === menuPanel?.window) && typeof a.bot === "string" ? drafts.get(a.bot) ?? "" : "");
  handle("moss:menu-preferences", (w, a) => {
    if (menuPanel && w === mainWindow && typeof a.enabled === "boolean" && typeof a.shortcut === "string" && personPressed(w)) {
      menuPanel.configure(a.enabled, a.shortcut);
    }
    // The pictures have no menu bar item: Settings' page of it is drawn with the settings a new one starts with.
    return menuPanel?.settings ?? ((typeof __MOSS_TEST_BUILD__ === "string") && args.render !== undefined ? { enabled: true, shortcut: "Command+Option+Shift+M", tip: true } : undefined);
  });
  on("moss:menu-action", (w, a) => {
    const fromPanel = menuPanel !== undefined && menuPanel.window === w;
    if (!fromPanel && w !== mainWindow) return;
    if (typeof a.bot === "string" && engine.hasBot(a.bot) && typeof a.draft === "string") {
      if (a.draft.length > MESSAGE_MAX) return;
      if (a.draft) drafts.set(a.bot, a.draft);
      else if (a.sent === undefined || a.sent === drafts.get(a.bot)) drafts.delete(a.bot);
    }
    if (!fromPanel || menuPanel === undefined) return;
    if (typeof a.height === "number") menuPanel.resize(a.height, a.reduced === true);
    if (typeof a.select === "string" && engine.hasBot(a.select)) {
      menuBot = a.select;
      menuPanel.select(menuBot);
      if (w.isFocused()) engine.markRead(menuBot, Date.now());
      pushPresence();
    }
    if (a.dismiss === true) menuPanel.dismiss();
    if (typeof a.stopWork === "string" && personPressed(w)) void engine.stopWork(a.stopWork);
    if (a.open && personPressed(w)) {
      menuPanel.close();
      if (a.open === "settings") showSettings("menu-bar");
      else if (menuBot) {
        const bot = menuBot;
        if (!mainWindow) pendingShow = { bot };
        else mainWindow.webContents.send("moss:show", { bot });
        void openWindow();
      } else void openWindow();
    }
  });
  handle("moss:view", () => ({ ...engine.view(), localEnvironment, firstRun: guideProgress.current !== "finished", sharedSetup: guideProgress.shared, checkpoint: guideProgress.current }));
  handle("moss:guide-step", (_w, a) => { guideProgress.save(a.step); });
  // The page's start: what is behind it (sync, so its first paint is the right one). Only MOSS's own page is told.
  ipcMain.on("moss:opaque", (event) => { event.returnValue = drawnPlain(); });
  ipcMain.on("moss:material", (event) => { event.returnValue = fromPage(event) !== undefined ? windowMaterial : "none"; });
  ipcMain.on(WINDOW_PAUSED_SYNC_CHANNEL, (event) => {
    const w = BrowserWindow.fromWebContents(event.sender);
    event.returnValue = w === null ? false : windowPause.isPaused(w.id);
  });
  handle("moss:show-pending", () => {
    const w = pendingShow;
    pendingShow = undefined;
    pageAsked = true;
    const h = handedWaits;
    handedWaits = undefined;
    // After this answer, so that the bot it opens is the one that stays.
    if (h !== undefined) setImmediate(() => handTo(h.bot, h.items, h.why));
    return w;
  });
  on("moss:showing", (_w, a) => {
    if (typeof a.bot === "string" && engine.hasBot(a.bot)) menuPanel?.select(a.bot);
    showing = typeof a.bot === "string" ? { bot: a.bot } : { page: typeof a.page === "string" ? a.page : "none" };
    if (typeof a.bot === "string" && engine.hasBot(a.bot)) { lastBot = a.bot; placeOpened(); }
    pushPresence();
    followScreenUse();
  });
  on("moss:enlarge", (w) => { if (w === mainWindow) smallWindow?.enlarge(); });
  handle("moss:conversation", (_w, a) => {
    const bot = str(a.bot, 64);
    if (bot === undefined) throw new Error("bad bot");
    return engine.conversation(bot, typeof a.before === "number" ? a.before : undefined);
  });
  handle("moss:send", async (w, a) => {
    const bot = str(a.bot, 64);
    if (typeof a.text === "string" && a.text.length > MESSAGE_MAX) return { ok: false, why: windowText("moss.bots.dynamic.messageTooLong") };
    const text = typeof a.text === "string" ? a.text.trim() : "";
    if (Array.isArray(a.images) && a.images.length > USER_SEND_PICTURES_MAX) return { ok: false, why: windowText("moss.bots.pages.pictureLimit", { limit: USER_SEND_PICTURES_MAX }) };
    const ids = Array.isArray(a.images) ? a.images.filter((x): x is string => typeof x === "string") : [];
    const images = ids.flatMap((id) => { const p = attachments.images.get(id); return p === undefined ? [] : [p]; });
    const fileIds = Array.isArray(a.files) ? a.files.filter((x): x is string => typeof x === "string").slice(0, 10) : [];
    const files = fileIds.flatMap((id) => { const f = attachments.files.get(id); return f === undefined ? [] : [f]; });
    if (images.length !== ids.length || files.length !== fileIds.length) return { ok: false, why: windowText("moss.bots.engine.noAttachment") };
    if (bot === undefined || (text === "" && images.length === 0 && files.length === 0)) return { ok: false, why: windowText("moss.bots.engine.nothingSend") };
    const pressed = pressOf(w, "send");
    if (!pressed.ok) return { ok: false, why: writeRefusalWords(pressed) };
    // The file in front goes along as an attached one does.
    const about = fileNameOf(a.about);
    let alongside: string | undefined;
    if (about !== undefined) {
      const at = await engine.placeOf(about.bot, about.file), along = at.path === undefined ? undefined : await attachments.takeShown(at.path, smallPicture);
      if (along === undefined) return { ok: false, about: false, why: windowText("moss.bots.pages.imageRetry", { name: about.name }) };
      if (along.kind === "image" && images.length === USER_SEND_PICTURES_MAX) {
        attachments.release([along.id]);
        return { ok: false, about: false, why: windowText("moss.bots.pages.imageFull", { limit: USER_SEND_PICTURES_MAX }) };
      }
      alongside = along.id;
      const picture = attachments.images.get(along.id), paper = attachments.files.get(along.id);
      if (picture !== undefined) images.push(picture); else if (paper !== undefined) files.push(paper);
    }
    const fitted = fitPictures(images, BOT_FILES_MAX - files.length, smallerPicture, text);
    if (fitted === undefined) {
      if (alongside !== undefined) attachments.release([alongside]);
      return { ok: false, why: windowText("moss.bots.engine.imagesTooLarge") };
    }
    const r = await engine.send(bot, text === "" ? (files.length > 0 ? "(a file)" : "(a picture)") : text, randomUUID(), fitted.images.map((p) => ({ mediaType: p.mediaType, data: p.data })), [...files, ...fitted.files].map((f) => ({ path: f.path })), str(a.replyTo, 200), MessageReplyOn.safeParse(a.on).data);
    if (alongside !== undefined) attachments.release([alongside]);
    if (r.ok) {
      attachments.release([...ids, ...fileIds]);
      if (drafts.get(bot)?.trim() === text) drafts.delete(bot);
    }
    return r;
  });
  handle("moss:react", async (w, a) => {
    const bot = str(a.bot, 64), message = str(a.message, 200), piece = a.piece === undefined ? "0" : str(a.piece, 4), emoji = a.emoji === null ? null : str(a.emoji, 32);
    if (bot === undefined || message === undefined || piece === undefined || emoji === undefined) return { ok: false, why: windowText("moss.bots.engine.nothingReact") };
    const pressed = pressOf(w, "react");
    if (!pressed.ok) return { ok: false, why: writeRefusalWords(pressed) };
    return engine.react(bot, message, emoji, piece, typeof a.words === "string" ? a.words : undefined);
  });
  handle("moss:reply-thread", (_w, a) => {
    const bot = str(a.bot, 64), message = str(a.message, 200);
    return bot === undefined || message === undefined ? undefined : engine.replyThread(bot, message);
  });
  // A connector's page (MCP Apps) a bot attached to its message: opened, and one JSON-RPC message of its at a time (`conversation/McpPage.tsx`).
  handle("moss:page-open", async (_w, a) => {
    const bot = str(a.bot, 64), callId = str(a.callId, 256);
    const page = bot === undefined || callId === undefined ? undefined : await engine.openPage(bot, callId);
    return page === undefined ? undefined : { src: pageFrames.add(page), maxHeight: page.maxHeight };
  });
  on("moss:page-close", (_w, a) => { const src = str(a.src, 128); if (src !== undefined) { pageFrames.drop(src); filePreviews.drop(src); } });
  handle("moss:page-request", (w, a) => {
    const bot = str(a.bot, 64), callId = str(a.callId, 256), src = str(a.src, 128), method = (a.message as { method?: unknown } | null | undefined)?.method;
    if (bot === undefined || callId === undefined || src === undefined || !pageFrames.has(src)) return undefined;
    return engine.requestPage(bot, callId, a.message, (method === "ui/message" || method === "ui/open-link") && pressedInPage(w, src));
  });
  // A file the window shows, for the message to a bot: got here if it lies elsewhere, then kept as a picked one is.
  handle("moss:hand-file", async (_w, a) => {
    const bot = str(a.bot, 64), f = fileNameOf(a.file);
    if (bot === undefined || f === undefined) return;
    const at = await engine.placeOf(f.bot, f.file), item = at.path === undefined ? undefined : await attachments.takeShown(at.path, smallPicture);
    handTo(bot, item === undefined ? [] : [item], item === undefined ? windowText("moss.bots.pages.attachFailed", { name: f.name, why: at.why ?? "" }).trim() : undefined);
  });
  handle("moss:open-shown", (w, a) => {
    const action = a.action === "open" || a.action === "reveal" ? a.action : undefined, f = fileNameOf(a.file);
    if (f === undefined || action === undefined || headless || !personPressed(w)) return { ok: false };
    return engine.openShown(f.bot, f.file, action);
  });
  handle("moss:library-preview", (_w, a) => { const id = str(a.id, 700); return id === undefined ? {} : engine.libraryPreview(id); });
  handle("moss:library-page", async (_w, a) => {
    const id = str(a.id, 700);
    if (id === undefined) return undefined;
    const pages = filePreviews.pages;
    const page = await engine.libraryPage(id);
    return page === undefined ? undefined : pages.add(page);
  });
  editors.wire();
  figures.wire(ipcMain);
  handle("moss:figure-open", (_w, a) => figures.open(a.bot, a.have, lastLanguage ?? "en", a.still === true, a.small === true));
  on("moss:figure-close", (_w, a) => { if (typeof a.src === "string") figures.drop(a.src); });
  handle("moss:editor-catalogue", () => editors.catalogue(lastLanguage ?? "en"));
  handle("moss:editor-open", (_w, a) => editors.open(a.file, a.mode, lastLanguage ?? "en"));
  on("moss:editor-close", (_w, a) => { if (typeof a.src === "string") editors.drop(a.src); });
  handle("moss:file-look", async (_w, a) => {
    const f = fileNameOf(a.file);
    if (f === undefined || !canShow(f.name)) return {};
    const previews = filePreviews;
    const { path } = await engine.placeOf(f.bot, f.file);
    if (path === undefined) return {};
    // (Linux draws no document: there a picture alone.)
    return previews.show(path, async (p) => {
      const image = process.platform === "linux" ? nativeImage.createFromPath(p) : await nativeImage.createThumbnailFromPath(p, { width: 1520, height: 2200 });
      return image.isEmpty() ? undefined : image.toDataURL();
    }).catch(() => ({}));
  });
  handle("moss:drag-out", (w, a) => {
    if (headless) return false;
    if (a.start !== true) return dragsOut.ready(a.file);
    const out = dragsOut.start(a.file);
    if (out !== undefined) w.webContents.startDrag(out);
    return out !== undefined;
  });
  on("moss:file-in-front", (w, a) => { if (w === mainWindow) fileInFront = a.front === true; });
  handle("moss:pick-attachments", async (w) => {
    if (headless) return [];
    const panel = menuPanel?.window === w ? menuPanel : undefined;
    if (panel) panel.picking = true;
    const r = await dialog.showOpenDialog(w, { properties: ["openFile", "multiSelections"] }).finally(() => {
      if (panel) panel.picking = false;
    });
    if (r.canceled) return [];
    return takeAll(r.filePaths.slice(0, STORE_FILES_MAX));
  });
  // A pasted screenshot may have only bytes. Its thumbnail goes back, and the original stays here until Send.
  handle("moss:drop-attachments", (_w, a) => {
    return attachments.takeDrop(Array.isArray(a.items) ? a.items : [], smallPicture, (bytes) => pickedPreview(nativeImage.createFromBuffer(bytes)), smallerPicture);
  });
  // A chip's x, or a composer going away: main lets go of what it kept for these ids.
  on("moss:release-attachments", (_w, a) => {
    attachments.release(Array.isArray(a.ids) ? a.ids.filter((x): x is string => typeof x === "string").slice(0, 64) : []);
  });
  handle("moss:create-bot", async (w, a) => {
    const name = typeof a.name === "string" ? a.name.trim().slice(0, 80) : "";
    if (name === "") return { ok: false, why: windowText("moss.bots.engine.name") };
    if (!personPressed(w)) return { ok: false, why: windowText("moss.bots.engine.botPress") };
    const face = ProtocolBotFace.safeParse(a.face);
    if (a.face !== undefined && !face.success) return { ok: false, why: windowText("moss.bots.engine.chooseFace") };
    return engine.createBot(name, str(a.model, 200), face.data, str(a.effort, 32), str(a.instructions, 200_000));
  });
  on("moss:mark-read", (w, a) => {
    if (w !== mainWindow && !w.isFocused()) return;
    const bot = str(a.bot, 64);
    if (bot !== undefined) engine.markRead(bot, Date.now());
  });
  on("moss:place-bot", (_w, a) => {
    const bot = str(a.bot, 64);
    if (bot !== undefined && typeof a.pinned === "boolean" && Number.isInteger(a.index)) engine.placeBot(bot, { pinned: a.pinned, index: a.index as number });
  });
  on("moss:pin-bot", (_w, a) => {
    const bot = str(a.bot, 64);
    if (bot !== undefined && typeof a.pinned === "boolean") engine.pinBot(bot, a.pinned);
  });
  handle("moss:routines", (_w, a) => engine.routines(str(a.bot, 64) ?? ""));
  handle("moss:routine-starts", (_w, a) => engine.routineStarts(str(a.bot, 64) ?? ""));
  handle("moss:connect-part", (w, a) => {
    const plugin = str(a.plugin, 128);
    if (plugin === undefined || !personPressed(w)) return { ok: false, why: windowText("moss.bots.routine.connectPress") };
    return engine.connectPart(plugin);
  });
  handle("moss:routine-instructions", (_w, a) => {
    const bot = str(a.bot, 64);
    const id = str(a.id, 128);
    if (bot === undefined || id === undefined) return { ok: false, why: windowText("moss.bots.engine.routineMissing") };
    return engine.routineInstructions(bot, id);
  });
  handle("moss:run-routine", (w, a) => {
    const id = str(a.id, 128);
    if (id === undefined) return { ok: false, why: windowText("moss.bots.engine.routineMissing") };
    if (!personPressed(w)) return { ok: false, why: windowText("moss.bots.engine.runPress") };
    return engine.runRoutine(id);
  });
  handle("moss:create-routine", (w, a) => {
    const bot = str(a.bot, 64), routine = routineNewOf(a.routine);
    if (bot === undefined || routine === undefined) return { ok: false, why: windowText("moss.bots.pages.routineNeeds") };
    if (!personPressed(w)) return { ok: false, why: windowText("moss.bots.pages.routinePress") };
    return engine.createRoutine(bot, routine);
  });
  handle("moss:edit-routine", (w, a) => {
    const bot = str(a.bot, 64);
    const id = str(a.id, 128);
    const patch = routineEditOf(a.patch);
    if (bot === undefined || id === undefined || patch === undefined) return { ok: false, why: windowText("moss.bots.engine.nothingChange") };
    if (!personPressed(w)) return { ok: false, why: windowText("moss.bots.engine.editPress") };
    return engine.editRoutine(bot, id, patch);
  });
  handle("moss:copy-routine-address", (w, a) => {
    const bot = str(a.bot, 64), id = str(a.id, 128);
    if (bot === undefined || id === undefined) return { ok: false, why: windowText("moss.bots.engine.routineMissing") };
    if (!personPressed(w)) return { ok: false, why: windowText("moss.bots.engine.copyPress") };
    return engine.copyRoutineAddress(id, a.again === true, (text) => clipboard.writeText(text));
  });
  handle("moss:remove-routine", (w, a) => {
    const bot = str(a.bot, 64), id = str(a.id, 128);
    if (bot === undefined || id === undefined) return { ok: false, why: windowText("moss.bots.engine.routineMissing") };
    if (!personPressed(w)) return { ok: false, why: windowText("moss.bots.engine.deletePress") };
    return engine.removeRoutine(bot, id);
  });
  handle("moss:memory", (_w, a) => engine.memory(str(a.bot, 64) ?? ""));
  handle("moss:memory-file", (_w, a) => {
    const bot = str(a.bot, 64);
    const path = str(a.path, 1024);
    if (bot === undefined || path === undefined) return { ok: false, why: windowText("moss.bots.engine.fileMissing") };
    return engine.memoryFile(bot, path);
  });
  handle("moss:pictures", (_w, a) => engine.pictures(str(a.bot, 64) ?? ""));
  handle("moss:picture-open", (_w, a) => engine.openPicture(str(a.id, 64) ?? ""));
  on("moss:picture-close", (_w, a) => { const id = str(a.id, 64); if (id !== undefined) { engine.closePicture(id); void takeOver.release(id); } });
  // Taking a bot's browser tab over (the owner's ruling of 2026-12-10): the person's input goes on only as their own press allows
  // (take-over.ts), and Give back is their own click.
  handle("moss:take-tab", (_w, a) => takeOver.tab(str(a.pictureId, 64) ?? ""));
  on("moss:take-input", (_w, a) => {
    const tab = str(a.tab, 128);
    // The press that takes the tab is read when the take is decided (take-over.ts `pressed`), in this window's own frame.
    if (tab !== undefined && Array.isArray(a.events)) takeOver.input(tab, a.events);
  });
  handle("moss:take-give-back", (w, a) => {
    const tab = str(a.tab, 128);
    if (tab === undefined || !personPressed(w, "giving a tab back")) return false;
    return takeOver.giveBack(tab);
  });
  // A bot at a computer: the card in its chat and its Screen page. Taking its screen over goes through a watch, which only the person's own press began (below).
  const worker = (v: unknown): { bot: string } | undefined => { const bot = str((v as { bot?: unknown } | undefined)?.bot, 64); return bot === undefined ? undefined : { bot }; };
  handle("moss:work-list", () => engine.work.works());
  handle("moss:work-picture", (_w, a) => { const who = worker(a.who), computer = str(a.computer, 200); return who === undefined || computer === undefined ? undefined : engine.work.picture(who, computer, typeof a.after === "number" ? a.after : 0); });
  handle("moss:work-take", (_w, a) => { const who = worker(a.who), computer = str(a.computer, 200), stream = str(a.stream, 128); return who === undefined || computer === undefined || stream === undefined ? false : engine.work.take(who, computer, stream); });
  handle("moss:work-give-back", (_w, a) => { const who = worker(a.who), computer = str(a.computer, 200); return who === undefined || computer === undefined ? false : engine.work.giveBack(who, computer); });
  // Another computer's screen (remote-screen.ts): the person's own press on "Watch" starts it, the engine's window door carries it.
  handle("moss:screen-environments", () => remoteScreens.environments());
  handle("moss:screen-watch", (w, a) => {
    const computer = str(a.computer, 200);
    const display = typeof a.display === "number" && Number.isInteger(a.display) && a.display >= 0 ? a.display : undefined;
    if (computer === undefined || (display === undefined && a.display !== undefined)) return { ok: false, why: windowText("moss.bots.engine.noDisplay") };
    if (!personPressed(w, "watching another environment's screen")) return { ok: false, why: windowText("moss.bots.engine.screenPress") };
    return remoteScreens.watch(computer, display, ...(a.main === true ? [true] as const : []));
  });
  on("moss:screen-consumed", (_w, a) => { const s = str(a.session, 128); if (s !== undefined && typeof a.bytes === "number") remoteScreens.consumed(s, a.bytes); });
  handle("moss:screen-write", (_w, a) => { const s = str(a.session, 128); return s !== undefined && a.bytes instanceof Uint8Array ? remoteScreens.write(s, a.bytes) : undefined; });
  handle("moss:screen-stop", (_w, a) => remoteScreens.stop(str(a.session, 128) ?? ""));
  handle("moss:card-frame", (w, a) => {
    const cardId = str(a.cardId, 64);
    if (cardId === undefined) return undefined;
    const placed = engine.view().cards.some((c) => c.id === cardId);
    if (!placed) return undefined;
    const mf = w.webContents.mainFrame;
    const made = sealed.mint(cardId, OWN_ELEMENT, { parent: { processId: mf.processId, routingId: mf.routingId } }, w.id);
    if (made !== undefined && (a.place === "box" || a.place === "bell")) {
      cardStands.set(made.token, a.place);
      if (cardStands.size > 128) cardStands.delete(cardStands.keys().next().value!);
    }
    return made === undefined ? undefined : `${SEALED_SCHEME}://card/${encodeURIComponent(cardId)}/${OWN_ELEMENT}?token=${encodeURIComponent(made.token)}`;
  });
  on("moss:talk", (w, a) => {
    if (a.phase === "down") {
      const bot = str(a.bot, 64);
      if (bot !== undefined && engine.hasBot(bot) && personPressed(w, "voice")) talk.down("button", bot);
    } else talk.up();
  });
  handle("moss:plugins", () => engine.plugins());
  handle("moss:set-availability", (w, a) => {
    const server = str(a.server, 256);
    const tool = str(a.tool, 256);
    const availability = (TOOL_AVAILABILITIES as readonly string[]).includes(String(a.availability)) ? a.availability as ToolAvailability : undefined;
    if (server === undefined || tool === undefined || availability === undefined || !personPressed(w)) return false;
    return engine.setAvailability(server, tool, availability);
  });
  handle("moss:add-plugin", async (w, a) => {
    // Two buttons, one picker each, so the dialog is the same on every OS (a dialog that is both file and folder is a
    // folder picker on Windows and Linux): a folder installs as a folder, a file as an agent file (a zip is refused with
    // words, inside `addPlugin`).
    if (a.folder === true || a.file === true) {
      if (headless) return { ok: false, why: "No dialog in a headless run." };
      const folder = a.folder === true;
      const r = await dialog.showOpenDialog(w, { properties: [folder ? "openDirectory" : "openFile"], title: folder ? windowText("moss.bots.engine.pluginFolder") : windowText("moss.bots.engine.pluginFile") });
      if (r.canceled || r.filePaths[0] === undefined) return { ok: false, why: windowText("moss.bots.engine.noChoice") };
      return engine.addPlugin(folder ? { folder: r.filePaths[0] } : { file: r.filePaths[0] });
    }
    const link = str(a.link, 2_000);
    return link === undefined ? { ok: false, why: windowText("moss.bots.engine.noLink") } : engine.addPlugin({ link });
  });

  handle("moss:settings", () => engine.settings());
  handle("moss:bot-settings", (_w, a) => engine.botSettings(str(a.bot, 64) ?? ""));
  handle("moss:set-bot-setting", (w, a) => {
    const bot = str(a.bot, 64);
    const pluginId = str(a.pluginId, 200);
    const key = str(a.key, 128);
    if (bot === undefined || pluginId === undefined || key === undefined || !personPressed(w)) return false;
    return engine.setBotSetting(bot, pluginId, key, a.value ?? null);
  });
  // The look: read (and applied) when the window asks; a pick is the person's own press, applied once the engine kept it.
  handle("moss:retry-engine", () => { connection.retryNow(); });
  // The version the person went back from: their own press installs it, through the catch-up while MOSS is behind its engine, else through the gate.
  handle("moss:install-update", (w) => {
    if (!personPressed(w)) return false;
    if (releaseNow?.kind === "cannot" && releaseNow.way === "back") catchUp.press();
    else void installs.press();
    return true;
  });
  handle("moss:appearance", async () => {
    const r = await engine.appearance();
    if ("theme" in r) applyTheme(r.theme);
    return r;
  });
  // The app icon: read when the page asks; a pick is the person's own press, kept in userData and worn at once.
  handle("moss:app-icon", () => loadedAppIconChoice());
  handle("moss:set-app-icon", (w, a) => {
    return personPressed(w) && wearAppIcon(parseAppIconChoice(a.choice));
  });
  handle("moss:set-appearance", async (w, a) => {
    const theme = a.theme === "light" || a.theme === "dark" || a.theme === "system" ? a.theme : undefined;
    if (theme === undefined || !personPressed(w)) return false;
    const kept = await engine.setAppearance(theme);
    if (kept) applyTheme(theme);
    return kept;
  });
  // The notifier's switches: read when the page asks; a flip is the person's own press.
  handle("moss:notifications", () => engine.notifications());
  handle("moss:set-notification", (w, a) => {
    const key = (NOTIFICATION_KEYS as readonly unknown[]).includes(a.key) ? (a.key as NotificationKey)
      : typeof a.key === "string" && a.key.startsWith("push.") && a.key.length <= 300 ? a.key as `push.${string}` : undefined;
    if (key === undefined || typeof a.on !== "boolean" || !personPressed(w)) return { ok: false as const, why: windowText("moss.bots.engine.noticePress") };
    return engine.setNotification(key, a.on);
  });
  handle("moss:set-level", (w, a) => {
    const computer = str(a.computer, 128);
    const level = str(a.level, 32);
    if (computer === undefined || (level !== "ask-risky" && level !== "automatic") || !personPressed(w)) return false;
    return engine.setLevel(computer, level);
  });
  // Settings' own calls (settings-calls.ts): a read any time, a change only right after the person's press.
  handle("moss:settings-call", (w, a) => {
    const method = str(a.method, 64);
    const kind = method !== undefined && Object.hasOwn(SETTINGS_CALLS, method) ? SETTINGS_CALLS[method] : undefined;
    if (method === undefined || kind === undefined) return { ok: false as const };
    const params = settingsParams(method, a.params);
    const listing = method === "plugin.update" && params.list === true;
    if (kind === "press" && !listing && !personPressed(w)) return { ok: false as const };
    return engine.settingsCall(method, params);
  });
  // How agents reach other environments: the person's own pick in Settings, through the one settings list.
  handle("moss:set-attach-mode", (w, a) => {
    const mode = a.mode === "attached" || a.mode === "by-folder" ? a.mode : undefined;
    if (mode === undefined || !personPressed(w)) return false;
    return engine.setAttachMode(mode);
  });

  // Pairing a device and removing one (spec §8.1): each the person's own press; the engine raises the sealed card for adding
  // (itself, once the other device is in: the joining window shows the words for comparison) and for removing, and the router places
  // it in this window. Nothing here applies either, and there is no call that confirms.
  const pairingPress = (w: BrowserWindow): { ok: false; why: string } | undefined =>
    personPressed(w) ? undefined : { ok: false, why: windowText("moss.bots.engine.pairPress") };
  handle("moss:secret-submit", (w, a) => {
    if (!personPressed(w) || typeof a.request !== "string" || (a.value !== null && typeof a.value !== "string")) return false;
    return engine.submitSecret(a.request, a.value);
  });
  handle("moss:pair-begin", (w) => pairingPress(w) ?? engine.pairBegin());
  handle("moss:pair-join", (w, a) => {
    const code = str(a.code, 4_096);
    return pairingPress(w) ?? (code === undefined ? { ok: false as const, why: windowText("moss.bots.engine.noCode") } : engine.pairJoin(code));
  });
  // The engine's notices: marking one seen or dismissing it is the person's own click in the window.
  handle("moss:notices-seen", (_w, a) => engine.noticesSeen(str(a.id, 64)));
  handle("moss:notices-dismiss", (_w, a) => engine.noticesDismiss(str(a.id, 64)));
  handle("moss:review-folder", (_w, a) => engine.reviewFolder(str(a.id, 64) ?? ""));
  handle("moss:relay", () => engine.relay());
  handle("moss:set-relay", (w, a) => {
    const c = (a.choice !== null && typeof a.choice === "object" ? a.choice : {}) as { mode?: unknown; url?: unknown };
    const mode = c.mode === "n0" || c.mode === "off" || c.mode === "custom" ? c.mode : undefined;
    const url = str(c.url, 2_048);
    if (mode === undefined || !personPressed(w)) return { ok: false as const, why: windowText("moss.bots.engine.relayPress") };
    return engine.setRelay({ mode, ...(url !== undefined ? { url } : {}) });
  });
  handle("moss:pair-cancel", (w) => (personPressed(w) ? engine.pairCancel() : false));
  handle("moss:remove-device", (w, a) => {
    const id = str(a.id, 128);
    if (id === undefined || !personPressed(w)) return false;
    return engine.removeDevice(id);
  });

  handle("moss:set-permission", (w, a) => {
    const server = str(a.server, 256);
    const tool = str(a.tool, 256);
    const permission = a.permission === "allow" || a.permission === "ask" || a.permission === "deny" ? a.permission : undefined;
    if (server === undefined || tool === undefined || permission === undefined || !personPressed(w)) return false;
    return engine.setPermission(server, tool, permission);
  });
  handle("moss:sign-in", async (w, a) => {
    const pluginId = str(a.pluginId, 200);
    const index = typeof a.index === "number" && Number.isInteger(a.index) && a.index >= 0 && a.index < 32 ? a.index : undefined;
    const key = typeof a.key === "string" && a.key.length > 0 && a.key.length <= 8192 ? a.key : undefined;
    if (pluginId === undefined || index === undefined) return { ok: false, why: windowText("moss.bots.engine.invalidSignIn") };
    if (!personPressed(w)) return { ok: false, why: windowText("moss.bots.engine.signInPress") };
    const r = await engine.signIn(pluginId, index, key);
    if ("authorizeUrl" in r && typeof r.authorizeUrl === "string") {
      // The browser sign-in's page opens in the person's own browser, from main; the window never sees the link.
      if (!headless && r.authorizeUrl.startsWith("https://")) void shell.openExternal(r.authorizeUrl);
      return { state: r.state };
    }
    return r;
  });
  // "Renew here instead": only right after the person's own click, for a sign-in's record id.
  handle("moss:renew-here", (w, a) => {
    const id = str(a.id, 600);
    if (id === undefined || !/^(named|plugin):\S+$/.test(id)) return { ok: false, why: windowText("moss.bots.engine.invalidSignIn") };
    if (!personPressed(w)) return { ok: false, why: windowText("moss.bots.engine.renewPress") };
    return engine.renewHere(id);
  });
  handle("moss:sign-out", (w, a) => {
    const pluginId = str(a.pluginId, 200);
    const index = typeof a.index === "number" && Number.isInteger(a.index) && a.index >= 0 && a.index < 32 ? a.index : undefined;
    if (pluginId === undefined || index === undefined || !personPressed(w)) return false;
    return engine.signOut(pluginId, index);
  });
  // The waifucave account's own sign-in and sign-out (not a plugin's): each only right after the person's press; the sign-in
  // page opens in their browser from main, https only.
  handle("moss:account-sign-in", (w, a) => {
    const provider = a.provider === "discord" || a.provider === "google" ? a.provider : undefined;
    if (provider === undefined) return { ok: false, why: windowText("moss.bots.engine.invalidSignIn") };
    if (!personPressed(w, "the account's sign-in")) return { ok: false, why: windowText("moss.bots.engine.loginPress") };
    return startAccountSignIn(engine, provider, (url) => { if (!headless) void shell.openExternal(url); });
  });
  handle("moss:account-sign-out", (w) => (personPressed(w, "the account's sign-out") ? engine.accountSignOut() : { ok: false, why: windowText("moss.bots.engine.signOutPress") }));
  handle("moss:bot-record", (_w, a) => engine.botRecord(str(a.id, 64) ?? ""));
  handle("moss:set-bot-tool-type", (w, a) => {
    const bot = str(a.bot, 64);
    if (!bot || (a.value !== "normal" && a.value !== "script") || !personPressed(w)) return false;
    return engine.setBotToolType(bot, a.value);
  });
  handle("moss:set-bot-lan", (w, a) => {
    const bot = str(a.bot, 64);
    return bot !== undefined && typeof a.on === "boolean" && personPressed(w) ? engine.setBotLan(bot, a.on) : false;
  });
  handle("moss:bot-instructions", (_w, a) => engine.botInstructions(str(a.id, 64) ?? ""));
  handle("moss:edit-bot", (w, a) => {
    const id = str(a.id, 64);
    const p = (a.patch ?? {}) as Record<string, unknown>;
    if (id === undefined || !personPressed(w)) return false;
    const patch: BotEdit = {};
    if (typeof p.name === "string" && p.name.trim() !== "") patch.name = p.name.trim().slice(0, 80);
    if (typeof p.instructions === "string") patch.instructions = p.instructions.slice(0, 200_000);
    for (const k of ["model", "effort"] as const) if (p[k] === null || typeof p[k] === "string") patch[k] = p[k] === null ? null : String(p[k]).slice(0, 200);
    if (p.visualAnswers === null || typeof p.visualAnswers === "boolean") patch.visualAnswers = p.visualAnswers;
    if (p.ownWork === null || typeof p.ownWork === "boolean") patch.ownWork = p.ownWork;
    if (p.face === null) patch.face = null;
    else if (p.face !== undefined) {
      // The record's own schema (four traits, the kit's names or a #rrggbb colour): anything else isn't sent.
      const face = ProtocolBotFace.safeParse(p.face);
      if (!face.success) return false;
      patch.face = face.data;
    }
    return engine.editBot(id, patch);
  });
  handle("moss:models", () => engine.models());
  // The setup guide (2026-11-20): the engine's setup, the providers to add, a provider's terms, the default model, a skip.
  handle("moss:setup", () => engine.setup());
  handle("moss:setup-providers", () => engine.setupProviders());
  handle("moss:open-terms", (w, a) => {
    const pluginId = str(a.pluginId, 200);
    const link = pluginId === undefined ? undefined : engine.termsLink(pluginId);
    if (link === undefined || !link.startsWith("https://") || !personPressed(w)) return false;
    // The person's own browser, from main; a headless run opens nothing on the screen.
    if (!headless) void shell.openExternal(link);
    return true;
  });
  handle("moss:set-default-model", (w, a) => {
    const model = str(a.model, 200);
    if (model === undefined) return { ok: false, why: windowText("moss.bots.engine.invalidModel") };
    if (!personPressed(w)) return { ok: false, why: windowText("moss.bots.engine.modelPress") };
    return engine.setDefaultModel(model);
  });
  handle("moss:skip-setup", (w) => (personPressed(w) ? engine.skipSetup() : false));
  // The Windows sandbox's button (the guide's Windows step, Settings): the state any time; the setup only right after the person's own press.
  handle("moss:sandbox", () => engine.sandbox());
  handle("moss:sandbox-setup", (w) => (personPressed(w, "the sandbox's setup") ? engine.setUpSandbox() : engine.sandbox()));
  // MOSS Screen's two macOS grants (a Settings row): the state any time (it never makes macOS prompt); the asking only right after the person's own press.
  handle("moss:screen-grants", () => engine.screenGrants());
  handle("moss:screen-ask", (w) => (personPressed(w, "allowing screen viewing") ? engine.askScreenGrants() : engine.screenGrants()));
  // "Use moss in the terminal" (a Settings row): the state any time; the switch only right after the person's own press.
  handle("moss:cli-path", () => engine.cliPath());
  handle("moss:version", () => engine.version());
  handle("moss:cli-path-set", (w, a) => (typeof a.on === "boolean" && personPressed(w, "the terminal switch") ? engine.setCliPath(a.on) : engine.cliPath()));
  handle("moss:archive-bot", (w, a) => {
    const id = str(a.id, 64);
    if (id === undefined || !personPressed(w)) return false;
    return engine.archiveBot(id);
  });
  // The deletion lane: each only right after the person's own press, and each ends on the engine's sealed card.
  handle("moss:delete-bot", (w, a) => {
    const id = str(a.id, 64);
    if (id === undefined || !personPressed(w)) return false;
    return engine.deleteBot(id);
  });
  handle("moss:delete-conversation", (w, a) => {
    const bot = str(a.bot, 64);
    if (bot === undefined || !personPressed(w)) return false;
    return engine.deleteConversation(bot);
  });
  handle("moss:delete-account", (w) => (personPressed(w) ? engine.deleteAccount() : false));
  handle("moss:erase-everything", (w) => (personPressed(w) ? engine.eraseEverything() : false));
  handle("moss:archived-bots", () => engine.archivedBots());
  handle("moss:retry", (w, a) => {
    const bot = str(a.bot, 64);
    if (bot === undefined) return { ok: false, why: windowText("moss.bots.engine.noBot") };
    if (!personPressed(w)) return { ok: false, why: windowText("moss.bots.engine.retryPress") };
    return engine.retry(bot, a.action === "shorten" ? "shorten" : undefined);
  });
  // A bot's waiting question is answered only right after the person's own press (a click on Send answer, or Enter in its box),
  // as a send is; the answers are text keyed by the question's own text, sized here before the engine sees them.
  handle("moss:answer", (w, a) => {
    const bot = str(a.bot, 64);
    const callId = str(a.callId, 200);
    const answers = textMap(a.answers);
    const notes = a.notes === undefined ? undefined : textMap(a.notes);
    if (bot === undefined || callId === undefined || answers === null || Object.keys(answers).length === 0 || notes === null) return { ok: false, why: windowText("moss.bots.engine.invalidAnswer") };
    if (!personPressed(w)) return { ok: false, why: windowText("moss.bots.engine.answerPress") };
    return engine.answerQuestion(bot, callId, answers, notes);
  });
  handle("moss:skip-question", (w, a) => {
    const bot = str(a.bot, 64);
    const callId = str(a.callId, 200);
    if (bot === undefined || callId === undefined) return { ok: false, why: windowText("moss.bots.engine.invalidQuestion") };
    if (!personPressed(w)) return { ok: false, why: windowText("moss.bots.engine.skipPress") };
    return engine.answerQuestion(bot, callId, {}, undefined, true);
  });
  // Stop on the composer: the person's own press ends the bot's turn (background tasks keep running).
  handle("moss:stop", (w, a) => {
    const bot = str(a.bot, 64);
    if (bot === undefined) return { ok: false, why: windowText("moss.bots.engine.noBot") };
    if (!personPressed(w)) return { ok: false, why: windowText("moss.bots.engine.stopPress") };
    return engine.stop(bot);
  });
  handle("moss:stop-screen-work", (w, a) => {
    const bot = str(a.bot, 64);
    if (bot === undefined) return { ok: false, why: windowText("moss.bots.engine.noBot") };
    if (!personPressed(w)) return { ok: false, why: windowText("moss.bots.engine.stopPress") };
    return engine.stopScreenWork(bot);
  });
  // A link in a bot's reply: the person's own click, an http, https or mailto address only, opened in their browser.
  handle("moss:coding-sessions", (_w, a) => {
    if (!Array.isArray(a.ids) || a.ids.length > 64 || !a.ids.every(sessionKey)) return undefined;
    return engine.codingSessions(a.ids);
  });
  handle("moss:bot-agents", (_w, a) => (a.bot === undefined || (typeof a.bot === "string" && a.bot.length <= 200) ? engine.botAgents(a.bot) : undefined));
  handle("moss:open-coding-session", (w, a) => {
    if (!sessionKey(a.id) || !personPressed(w) || headless) return false;
    return engine.openCodingSession(a.id);
  });
  handle("moss:show-places", (w, a) => {
    if (headless || process.platform !== "darwin" || !personPressed(w)) return false;
    try {
      const part = parseBasicReply(JSON.stringify({ type: "map", items: a.places }));
      if (part?.type !== "map") return false;
      const show = createRequire(import.meta.url)(join(here, "native", "places.node"));
      return show(JSON.stringify(part.items.map(({ title, lat, lon }) => ({ title, lat, lon })))) === true;
    } catch { return false; }
  });
  handle("moss:street-tiles", (w, a) => personPressed(w) ? streetTiles(a.z, a.x, a.y) : {});
  handle("moss:open-link", (w, a) => {
    const url = str(a.url, 4_000);
    if (url === undefined || !/^(https?:\/\/|mailto:)/i.test(url) || !personPressed(w)) return false;
    try { new URL(url); } catch { return false; }
    // A headless run opens nothing on the screen.
    if (!headless) void shell.openExternal(url);
    return true;
  });
  handle("moss:open-microphone-settings", (w) => {
    if (MICROPHONE_SETTINGS === undefined || !personPressed(w)) return false;
    if (!headless) void shell.openExternal(MICROPHONE_SETTINGS);
    return true;
  });
  handle("moss:open-reply-file", async (w, a) => {
    const bot = str(a.bot, 200);
    const seq = typeof a.seq === "number" && Number.isInteger(a.seq) && a.seq >= 0 ? a.seq : undefined;
    const n = typeof a.n === "number" && Number.isInteger(a.n) && a.n >= 1 && a.n <= 20 ? a.n : undefined;
    const action = a.action === "open" || a.action === "reveal" || a.action === "stat" ? a.action : undefined;
    if (bot === undefined || seq === undefined || n === undefined || action === undefined) return { ok: false };
    // Opening or revealing is the person's own press; asking (`stat`, for a gone file's greyed chip) is a read.
    if (action !== "stat" && (headless || !personPressed(w))) return { ok: false };
    return engine.openReplyFile(bot, seq, n, action);
  });
  handle("moss:restore-bot", (w, a) => {
    const id = str(a.id, 64);
    if (id === undefined || !personPressed(w)) return false;
    return engine.restoreBot(id);
  });
  // A bot's screen is watch only (§6.10): a click, key or scroll on it reaches nothing; main says so, and sends nothing.
  on("moss:picture-input", (_w, a) => {
    const kind = a.kind === "pointer" || a.kind === "key" || a.kind === "wheel" ? a.kind : "input";
    log(`picture: input refused (watch only): a ${kind} on the bot's screen reaches nothing`);
  });

  const picturesSent = new WeakMap<Electron.WebContents, PicturesSent>();
  engine.onView((v) => {
    menuLanguage(v.language);
    followScreenUse();
    menuPanel?.update(v);
    const rows = headless ? undefined : botIconRows(v);
    if (rows !== undefined) iconMenu.show(rows);
    const send = (to: Electron.WebContents, view: Parameters<Parameters<typeof engine.onView>[0]>[0]): void => {
      if (!picturesSent.has(to)) picturesSent.set(to, new PicturesSent());
      to.send("moss:view", picturesSent.get(to)!.slim(view));
    };
    const panel = menuPanel?.window?.webContents;
    if (panel !== undefined) send(panel, v);
    const w = mainWindow;
    if (w !== undefined && !w.isDestroyed()) send(w.webContents, { ...v, localEnvironment, firstRun: guideProgress.current !== "finished", sharedSetup: guideProgress.shared, checkpoint: guideProgress.current });
    pushPresence();
  });
  engine.onMessage((bot, m) => { mainWindow?.webContents.send("moss:message", bot, m); menuPanel?.window?.webContents.send("moss:message", bot, m); });
  engine.onConversationReset((bot) => { mainWindow?.webContents.send("moss:conversation-reset", bot); menuPanel?.window?.webContents.send("moss:conversation-reset", bot); });
  // Never nowhere: a bot's card no window or island draws (no host, MOSS not in front) is told with one notification;
  // its click brings MOSS forward at that bot, where the router then places the card in the conversation to be pressed.
  const notices = new CardNotices<Notification>();
  engine.onView(() => notices.settle((card) => engine.cardWaits(card)));
  if (process.platform === "darwin" && !headless && Notification.isSupported()) engine.onCardsListed(() => void takeLeft(Notification, cardOver((card) => engine.cardWaits(card))));
  engine.onElsewhere((card) => {
    const who = card.botName ?? windowText("moss.bots.notice.bot");
    // The person's needsYou switch off: no notification (said in the log as the other reasons are).
    void needsYouShown(() => engine.notifications()).then((on) => { needsYou(card.id, who, on, card.bot); });
  });
  const needsYou = (id: string, who: string, on: boolean, bot?: string): void => {
    const card = { id };
    if (!engine.cardWaits(id)) return;
    if (!on || headless || !Notification.isSupported()) { log(`card: ${card.id} is drawn nowhere now; the notification "${who} needs you" (not shown: ${!on ? "off" : headless ? "headless" : "no notifications"})`); return; }
    log(`card: ${card.id} is drawn nowhere now; the notification "${who} needs you" shown`);
    try {
      const n = new Notification({ ...(process.platform === "darwin" ? { id: systemId(cardNotice(id)) } : {}), title: windowText("moss.bots.dynamic.needsYou", { name: who }), body: windowText("moss.bots.engine.openToAnswer"), silent: true });
      notices.show(id, n);
      n.on("click", () => { if (bot !== undefined && engine.hasBot(bot)) showInWindow({ bot }); else bringWindowForward(() => mainWindow, openWindow); });
      n.show();
    } catch { /* the desktop has no notifications */ }
  };
  // A change the person made themselves (a device added from another computer, say): never raises, restores, shows,
  // focuses or opens the window by itself; when the window is not in front, one silent notification is shown instead,
  // whose click brings the window forward (the card keeps waiting in the window's strip).
  const ownChange = new OwnChangeNotifier({
    headless,
    notificationsSupported: () => Notification.isSupported(),
    needsYouOn: () => needsYouShown(() => engine.notifications()),
    isFront: () => {
      const w = mainWindow;
      if (w === undefined || w.isDestroyed()) return false;
      const s = standing(w.id);
      return s !== undefined && s.visible && !s.minimized && s.focused;
    },
    tells: (card) => engine.tellsOwn(card),
    bringForward: (card) => { bringWindowForward(() => mainWindow, openWindow); if (mainWindow !== undefined && !mainWindow.isDestroyed()) mainWindow.webContents.send("moss:show", { card } satisfies ShowWhat); },
    showNotification: (payload, onClick, card) => {
      if (!engine.cardWaits(card)) return;
      const n = new Notification({ ...(process.platform === "darwin" ? { id: systemId(cardNotice(card)) } : {}), ...payload });
      notices.show(card, n);
      n.on("click", onClick);
      n.show();
    },
    log,
    appName: "MOSS",
  });
  engine.onOwnChangeElsewhere((id) => { ownChange.forget(id); notices.withdraw(id); });
  engine.onOwnChange((id, notice, botName) => {
    void ownChange.notify({ id, ...(notice !== undefined ? { notice } : {}), ...(botName !== undefined ? { botName } : {}) });
  });
  engine.onPictureFrame((f) => mainWindow?.webContents.send("moss:picture-frame", f));
  engine.work.changed((e) => { if (mainWindow !== undefined && !mainWindow.isDestroyed()) mainWindow.webContents.send("moss:work-changed", e); });
}

// -------------------------------------------------------------------------------------------------
// The sealed frames' own channel (check 1 of press.ts; the rest is press.ts's)
// -------------------------------------------------------------------------------------------------

/** The sender is a sealed frame on its own token, bound as the mint said: its token and its binding key, or undefined. */
function sealedSender(event: IpcMainEvent | IpcMainInvokeEvent, token: unknown): { token: string; key: string; frame: string; windowId: number } | undefined {
  const f = event.senderFrame;
  const w = senderWindow(event);
  if (f === null || f.detached || w === undefined || w.isDestroyed() || event.sender !== w.webContents) return undefined;
  if (!f.url.startsWith(`${SEALED_SCHEME}://card/`)) return undefined;
  const t = str(token, 128);
  if (t === undefined || new URL(f.url).searchParams.get("token") !== t) return undefined;
  const key = f.parent !== null && !f.parent.detached ? `p:${f.parent.processId}:${f.parent.routingId}` : `m:${f.processId}:${f.routingId}`;
  if (sealed.boundOf(t) !== key) return undefined;
  return { token: t, key, frame: `${f.processId}:${f.routingId}`, windowId: w.id };
}

const cardHeights = new CardFrameHeights();
/** Which pages stand in the message box or behind the bell, by their token: a card can stand in both at once, each a page with its own height. */
const cardStands = new Map<string, "box" | "bell">();

/** The OS-wide half of the overlap check (overlap.ts, R12): which of our programs' windows lies over the place the person
 *  just pressed in MOSS's window (another app's window never counts), named by which, or undefined. With no window list
 *  (Windows, Linux, a Mac without the add-on built) the in-page reading stands alone (said once). A headless run (a test's,
 *  among other runs' windows) counts its own windows only. MOSS has no surfaces of its own (no island, no pill). */
let windowList: WindowList | undefined | null = null;
let overlapUnread = false;
const overlapSaid = { read: false, failed: false };
/** A press over a sealed button that no sealed page heard (sealed-miss.ts, MOSS Code's copy): Chromium handed the mouse-down
 *  over a drawn, visible button to the document that embeds it, or to none. The button's page is told to say "press
 *  again"; nothing is answered. The buttons' places: each pending sealed frame of the window that reported itself visible
 *  measures its own buttons, and each document above it says where its iframe sits, measured with no user gesture (a
 *  plugin's document lying about it can only move where MOSS looks). */
const missWatch = new MissWatch();

/** The sealed pages that said "visible" since they loaded (at most 512), and the redraw's pieces (sealed-redraw.ts). */
const sealedEverSeen = new Set<string>();
const redrawDeps: RedrawDeps = {
  frameOf: (pid, rid) => webFrameMain.fromId(pid, rid) ?? undefined,
  sealed,
  everSeen: sealedEverSeen,
  inWindow: (f) => {
    const contents = webContents.fromFrame(f as WebFrameMain);
    const win = contents === undefined ? null : BrowserWindow.fromWebContents(contents);
    return win !== null && !win.isDestroyed();
  },
  log,
  setTimeout: (fn, ms) => setTimeout(fn, ms),
};
async function noticeMissedPress(win: BrowserWindow, windowId: number): Promise<void> {
  const point = missWatch.missed(windowId);
  if (point === undefined || win.isDestroyed()) return;
  const within = <T,>(p: Promise<T>): Promise<T | null> => Promise.race([p.catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), 500))]);
  const buttons: { frame: WebFrameMain; token: string; option: string | undefined; box: Box }[] = [];
  for (const f of win.webContents.mainFrame.framesInSubtree) {
    let token: string | null = null;
    try { const u = new URL(f.url); token = u.protocol === `${SEALED_SCHEME}:` && u.host === "card" ? u.searchParams.get("token") : null; } catch { token = null; }
    if (token === null || !sealed.isTokenVisible(token)) continue;
    const cardId = sealed.cardOf(token);
    if (cardId === undefined || !sealed.isPending(cardId)) continue;
    // The page's own buttons, in its own viewport (a page of ours).
    const own = await within(f.executeJavaScript(`[...document.querySelectorAll(".seal-button")].map((b) => { const r = b.getBoundingClientRect(); return { option: b.dataset.option ?? null, x: r.x, y: r.y, width: r.width, height: r.height }; })`, true) as Promise<unknown>);
    if (!Array.isArray(own)) continue;
    // Each document above it: where its iframe sits (found by its own address, which carries its token); no user gesture.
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
      buttons.push({ frame: f, token, option: typeof b.option === "string" ? b.option : undefined, box: inWindow({ x: b.x, y: b.y, width: b.width, height: b.height }, offsets) });
    }
  }
  const hit = buttonAt(point, buttons);
  if (hit === undefined) return;
  log(`sealed: a press over ${sealed.cardOf(hit.token) ?? "?"} ${sealed.elementOf(hit.token) ?? "?"} reached no sealed page; it says press again`);
  await within(hit.frame.executeJavaScript(`window.__mossNotReady?.(${JSON.stringify(hit.option ?? null)})`, true) as Promise<unknown>);
}

function osCoverOf(windowId: number, point: { x: number; y: number } | undefined): string | undefined {
  try {
    if (windowList === null) windowList = loadWindowList(join(here, "native", "screen.node"), log);
    const win = BrowserWindow.fromId(windowId);
    const id = win === null || win.isDestroyed() ? undefined : windowIdOfMediaSource(win.getMediaSourceId());
    if (windowList === undefined || win === null || id === undefined) {
      if (!overlapUnread) { overlapUnread = true; log(`overlap: the OS window list wasn't read for a press (${windowList === undefined ? "no window list here" : "no window id"}); the in-page check stands alone`); }
      return undefined;
    }
    const content = win.getContentBounds();
    return coverOfPress({ list: windowList, windowNumber: id, content, point, pid: process.pid, headless, log, said: overlapSaid });
  } catch {
    // Fails open (overlap.ts coverOfPress): the page's own fresh reading still stands.
    return undefined;
  }
}

function wireSealed(): void {
  ipcMain.on("moss:press-seen", (event) => {
    const w = BrowserWindow.fromWebContents(event.sender);
    const f = frameKey(event.senderFrame);
    if (w !== null && f !== undefined) record.frameSaw(w.id, f);
  });
  ipcMain.handle("moss:sealed-answer", (event, a: { token?: unknown; option?: unknown; children?: unknown; press?: unknown; unlock?: unknown }) => {
    // The binding is the answer's own (the sender's parent frame), checked in the store; here the sender and its token.
    const f = event.senderFrame;
    const w = senderWindow(event);
    if (f === null || f.detached || w === undefined || event.sender !== w.webContents || !f.url.startsWith(`${SEALED_SCHEME}://card/`)) throw new Error("not a sealed frame");
    const t = str(a?.token, 128);
    if (t === undefined || new URL(f.url).searchParams.get("token") !== t) throw new Error("bad sealed answer");
    const key = f.parent !== null && !f.parent.detached ? `p:${f.parent.processId}:${f.parent.routingId}` : `m:${f.processId}:${f.routingId}`;
    const children = Array.isArray(a?.children) && a.children.every((c) => typeof c === "string") ? a.children as string[] : undefined;
    const press = parsePressRef(a?.press), given = unlockGivenOf(a?.unlock);
    const cardId = sealed.cardOf(t);
    return answerPress({
      sealed, record, log,
      placementOf: (id) => engine.placementOf(id),
      standing,
      cover: osCoverOf,
      keyReady: (ms) => answerKey.ready(ms),
      signer: answerKey,
      device: () => device,
      answer: async (x) => {
        const client = connection.client;
        if (client === undefined) return { accepted: false, reason: windowText("moss.bots.pages.notConnected") };
        // The password goes first, by its own door: only a right one lets the answer go.
        if (given !== undefined) {
          const taken = await client.request<{ ok: boolean; say?: string }>("unlock.enter", { card: x.id, ...given }, 40_000).catch(() => ({ ok: false, say: windowText("moss.bots.pages.passwordSend") }));
          if (!taken.ok) return { accepted: false, say: taken.say ?? windowText("moss.bots.pages.passwordRetry") };
        }
        return client.request<{ accepted: boolean; reason?: string }>("card.answer", x, 15_000);
      },
    }, { token: t, option: str(a?.option, 64), senderKey: key, frame: `${f.processId}:${f.routingId}`, windowId: w.id, ...(children !== undefined ? { children } : {}), ...(press !== undefined ? { press } : {}) }).then((r) => {
      // Why a press was refused, in plain words, beside the card in MOSS's own window (the sealed page shows only that it
      // was refused; its own line is lane RT's): what the engine said, or what covers the button and what to do.
      if (!r.accepted && r.say === undefined && cardId !== undefined && !w.isDestroyed()) w.webContents.send("moss:card-said", cardId, refusalWords(r));
      return r;
    });
  });
  ipcMain.on("moss:sealed-visible", (event, a: { token?: unknown; visible?: unknown }) => {
    const s = sealedSender(event, a?.token);
    if (s === undefined || typeof a.visible !== "boolean") return;
    sealed.markVisible(s.token, a.visible);
    // A page that said "visible" once is current: the redraw (sealed-redraw.ts) leaves it alone from then on.
    if (a.visible) {
      sealedEverSeen.add(s.token);
      if (sealedEverSeen.size > 512) sealedEverSeen.delete(sealedEverSeen.values().next().value!);
    }
  });
  ipcMain.on("moss:sealed-fresh", (event, a: { token?: unknown; seen?: unknown; ms?: unknown; press?: unknown }) => {
    const s = sealedSender(event, a?.token);
    const press = parsePressRef(a?.press);
    if (s === undefined || typeof a.seen !== "boolean" || press === undefined) return;
    sealed.noteFresh(s.token, press, a.seen);
    // How long the page took for the reading a press asked for, as the island's copy logs it: a limit that is too short shows in the log.
    const ms = typeof a.ms === "number" && Number.isFinite(a.ms) ? Math.max(0, Math.min(60_000, Math.round(a.ms))) : undefined;
    if (ms !== undefined) log(`sealed: press on ${sealed.cardOf(s.token) ?? "?"}: fresh report ${a.seen ? "uncovered" : ms >= FRESH_LIMIT_MS ? "none in time" : "covered"} after ${ms} ms`);
  });
  ipcMain.on("moss:sealed-press", (event, a: { token?: unknown; what?: unknown; press?: unknown }) => {
    const s = sealedSender(event, a?.token);
    if (s === undefined || typeof a.what !== "string") return;
    // The page's "received" opens the numbered press its report and its answer must carry (press-bound.ts).
    if (a.what === "received") { const press = parsePressRef(a.press); if (press !== undefined) sealed.notePress(s.token, press); }
    // A sealed page heard the press: it isn't a missed one (sealed-miss.ts).
    missWatch.heard(s.windowId);
    log(`sealed: press on ${sealed.cardOf(s.token) ?? "?"}: ${a.what.slice(0, 20)}`);
  });
  ipcMain.on("moss:sealed-size", (event, a: { token?: unknown; height?: unknown }) => {
    const s = sealedSender(event, a?.token);
    if (!s || typeof a.height !== "number" || !Number.isFinite(a.height)) return;
    const cardId = sealed.cardOf(s.token);
    if (!cardId) return;
    const stands = cardStands.get(s.token), next = cardHeights.report(s.token, a.height, stands !== undefined);
    if (next !== undefined) event.sender.send("moss:card-height", cardId, next, stands);
  });
  // The person ticked or unticked a box: kept while the card waits, so a page drawn again has it as they left it.
  ipcMain.on("moss:sealed-ticks", (event, a: { token?: unknown; children?: unknown }) => {
    const s = sealedSender(event, a?.token);
    if (s !== undefined && Array.isArray(a.children) && a.children.every((c) => typeof c === "string")) sealed.keepTicks(s.token, a.children as string[]);
  });
  // Paint is a presentation signal only. It never credits a press or changes answer readiness.
  ipcMain.on("moss:sealed-painted", (event, a: { token?: unknown }) => {
    const s = sealedSender(event, a?.token);
    if (!s || sealed.elementOf(s.token) !== OWN_ELEMENT) return;
    const cardId = sealed.cardOf(s.token);
    if (cardId) event.sender.send("moss:card-painted", cardId);
  });
  ipcMain.handle("moss:sealed-review", async (event, a: { token?: unknown; peek?: unknown }) => {
    const s = sealedSender(event, a?.token);
    const cardId = s === undefined ? undefined : sealed.cardOf(s.token);
    const client = connection.client;
    const ask = cardId === undefined || client === undefined ? undefined : () => client.request<{ state: string }>("plugin.review", { card: cardId, ...(a.peek === true ? { peek: true } : {}) }, 15_000);
    return reviewAnswer(a.peek === true, ask, { none: windowText("moss.bots.engine.noReview"), failed: () => windowText("moss.bots.engine.reviewFailed") });
  });
}

// -------------------------------------------------------------------------------------------------
// Start
// -------------------------------------------------------------------------------------------------

if (!app.requestSingleInstanceLock()) {
  app.exit(0);
} else if (args.quit) {
  // A first launch that only says "quit": nothing is running to quit, and none is started.
  app.exit(0);
} else {
  // Only the copy that runs: a second one that met the lock has left, and says nothing of what ran here.
  wentBack.runs();
  gpuGuard.ownStart();
  // A second launch with `--quit` (the Linux launcher's "Quit MOSS", a second run on Windows) quits this one; any other opens the window.
  app.on("second-instance", (_event, argv) => {
    if (parseLaunchArgs(argv).quit) app.quit();
    else if (!headless) { const ask = parseLaunchArgs(argv).ask; if (ask !== undefined) showInWindow(askedPlace(ask)); else void openWindow(); if (app.isPackaged) openedPaths.add(pathsIn(argv)); }
  });
  // Dropped on the Dock's icon or opened with MOSS: the Mac says it here, also before the app is ready.
  app.on("open-file", (event, path) => { event.preventDefault(); if (!headless) openedPaths.add([path]); });
  if (app.isPackaged && !headless) openedPaths.add(pathsIn(process.argv));
  // Closing the window only closes it; on macOS the app stays until quit, elsewhere it leaves. Neither stops any work.
  app.on("window-all-closed", () => {
    if (!ways.ending && windowsClosedQuits(process.platform, headless)) { windowsClosed = true; app.quit(); }
  });
  app.on("activate", () => { if (!headless) void openWindow(); });
  app.on("web-contents-created", (_e, contents) => {
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-attach-webview", (e) => e.preventDefault());
    // A sealed button's frame stuck under load gets its visibility changed so its page reads itself again (sealed-redraw.ts).
    contents.on("did-frame-finish-load", (_ev, isMain, pid, rid) => { if (!isMain) watchSealedDraw(redrawDeps, pid, rid); });
  });
  // The person's Quit tells the engine first (quit.ts: `pair.quit { handOver: false }`; the engine stops itself only when
  // MOSS is the last window of ours and no host owns the screen), then the connection closes.
  // The system ending the app (a logout, a restart, a shutdown) is no person's Quit: MOSS goes at once, holds nothing up and doesn't tell the engine to quit. The
  // engine gets the system's own signal where it ends with the session, and runs on where it is meant to.
  let quitTold = false;
  let windowsClosed = false;
  let systemEnds = false;
  const leaveNow = (): void => { log("quit: the system ends MOSS (the engine is not told to quit)"); gpuGuard.leaves(); presence.stop(); connection.stop(); installs.stop(); };
  gpuGuard.beforeSystemEnd(leaveNow);
  app.on("browser-window-created", (_e, w) => { w.on("session-end", () => { systemEnds = true; }); });
  app.on("before-quit", (e) => {
    // MOSS ends itself: Electron's own quit waits for every window to close, and one that opens meanwhile (MOSS was still starting) would keep it, and the logout.
    if (systemEnds) { e.preventDefault(); leaveNow(); prepareStop.abort(); dragsOut.end(); ways.exit(); return; }
    if (!quitTold) {
      e.preventDefault();
      if (!leaveEditors(mainWindow, () => app.quit())) return;
      quitTold = true;
      // A bot's tab the person holds is given back first (the bot is told), for at most two seconds.
      const gaveBack = connection.engineStopped ? Promise.resolve() : Promise.race([takeOver.releaseAll(), new Promise<void>((done) => setTimeout(done, 2_000))]).catch(() => undefined);
      void gaveBack.then(() => tellQuit({ client: connection.client, engineAsked: connection.engineStopped, closed: windowsClosed, log })).finally(() => {
        presence.stop();
        connection.stop();
        installs.stop();
        app.quit();
      });
      return;
    }
    presence.stop();
    connection.stop();
  });
  void app.whenReady().then(async () => {
    startClock.at("ready");
    // The Mac says it before it asks every app to quit; Linux at a shutdown.
    powerMonitor.on("shutdown", () => { systemEnds = true; });
    // A signal: on Linux a logout, which ends its helpers with it (`leaveAtSignal`).
    if (process.platform !== "win32") for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(sig, () => { const helpers = app.getAppMetrics().filter((m) => m.type !== "Browser").map((m) => m.pid); leaveNow(); leaveAtSignal({ platform: process.platform, helpers, exit: () => ways.exit() }); });
    if ((typeof __MOSS_TEST_BUILD__ === "string") && headless && process.env.MOSS_TEST_SYSTEM_ENDS !== undefined) {
      // The app's own tests: once the named file is there, the system ends the session as it does on this one: it says so, then has the app quit.
      const file = process.env.MOSS_TEST_SYSTEM_ENDS;
      const wait = setInterval(() => {
        if (!existsSync(file)) return;
        clearInterval(wait);
        if (process.platform === "win32") (BrowserWindow.getAllWindows()[0] as unknown as NodeJS.EventEmitter | undefined)?.emit("session-end");
        else (powerMonitor as unknown as NodeJS.EventEmitter).emit("shutdown");
        app.quit();
      }, 100);
    }
    // A bot's character moves for somebody: with nobody at the computer for some minutes it rests, but in a window in front (window-pause.ts).
    if (!headless) watchAway({ idle: () => powerMonitor.getSystemIdleTime(), away: (on) => windowPause.setAway(on) });
    powerMonitor.on("suspend", () => windowPause.setSuspended(true));
    powerMonitor.on("resume", () => windowPause.setSuspended(false));
    powerMonitor.on("lock-screen", () => windowPause.setScreenLocked(true));
    powerMonitor.on("unlock-screen", () => windowPause.setScreenLocked(false));
    if (process.platform === "darwin") {
      powerMonitor.on("user-did-resign-active", () => windowPause.setUserInactive(true));
      powerMonitor.on("user-did-become-active", () => windowPause.setUserInactive(false));
    }
    if (process.platform === "darwin" && !headless) {
      const observer = systemPreferences.subscribeNotification("AppleInterfaceThemeChangedNotification", applyAppIcon);
      app.once("will-quit", () => systemPreferences.unsubscribeNotification(observer));
    }
    // The app icon family: worn from the first paint, changed again every few hours when automatic, and
    // re-worn in the system's new appearance when the OS flips light/dark (the eyes follow it).
    applyAppIcon();
    nativeTheme.on("updated", () => {
      applyAppIcon();
      const buttons = windowBar().titleBarOverlay;
      if (buttons && typeof buttons === "object" && mainWindow && !mainWindow.isDestroyed()) mainWindow.setTitleBarOverlay(buttons);
    });
    setInterval(rotateAppIcon, APP_ICON_ROTATE_MS).unref?.();
    menuLanguage(engine.view().language);
    if (headless) log("audio: muted (headless: every page muted)");
    startFrontSeam();
    startGlassSeam();
    startAppearanceSeam();
    windowSession = session.fromPartition(WINDOW_PARTITION);
    await hardenSession(windowSession);
    startClock.at("session hardened");
    wireBridge();
    if (!headless && typeof __MOSS_TEST_BUILD__ !== "string") {
      menuPanel = new MenuPanel(() => engine.view(), { webPreferences: {
        preload: join(here, "preload.cjs"), session: windowSession, sandbox: true, contextIsolation: true,
        nodeIntegration: false, nodeIntegrationInSubFrames: true, webSecurity: true, webviewTag: false,
        spellcheck: false, navigateOnDragDrop: false, safeDialogs: true, autoplayPolicy: "user-gesture-required",
      } }, () => sealed.anyPending(), w => wireWindow(w, true));
    }
    wireSealed();
    // The window loads while the engine is placed and dialled (the start's seconds were these three one after another).
    if (args.ask !== undefined) pendingShow = askedPlace(args.ask);
    // The Mac forgets the Dock's menu with each quit; Windows keeps its tasks until the bots are read.
    if (!headless && process.platform === "darwin") iconMenu.show([]);
    mayOpen = true;
    const opened = openWindow().then((w) => { startClock.at("window loaded"); return w; });
    // Where this copy is, under the home, before the first dial (a packaged run or a test build; a source run records nothing).
    if (app.isPackaged || (typeof __MOSS_TEST_BUILD__ === "string")) writeOwnRecord(home, { bundlePath: ownBundle(), release, carriesEngine: carriesEngine(), carriesHost: ownHost() }, log);
    // Then its engine under the home, under the install lock (`engine install`), so the login item and every start use the NEWEST
    // installed copy, whichever app placed it; an item already registered is registered again from it (MOSS Code's same steps).
    // It runs beside the first dial: an engine that already answers is connected at once, and an OS start waits for it (`startEngine`).
    if (bundledEngine !== undefined && app.isPackaged && !(typeof __MOSS_TEST_BUILD__ === "string")) {
      // One run of the engine for all of it (`engine prepare`: placement, login item, start); the older steps only if it gave no answer.
      adopted = startClock.time("engine prepare", () => prepareHomeEngine({ binary: bundledEngine, home, profile, bundlePath: ownBundle(), signal: prepareStop.signal })).then(async (prep) => {
      // Quitting: the placement finished in the engine's own run; nothing more is asked of the OS for an app that leaves.
      if (prepareStop.signal.aborted) return;
        const placed = prep !== undefined
          ? (prep.placed === undefined ? undefined : { ...prep.placed, reregistered: prep.reregistered, status: prep.status })
          : await adoptHomeEngine(profile, {
            install: () => startClock.time("engine install", () => installEngineCopy({ binary: bundledEngine, home, profile, bundlePath: ownBundle() })),
            launcherFor: (binary) => startClock.launcher(cliLauncher({ binary, home, profile })),
            log,
          });
        // Kept for the first OS start only while not yet connected (a dial that connected meanwhile needs neither).
        if (!engineAnswered(connection.state.kind)) {
          adoptedStatus.put(prep !== undefined ? prep.status : placed?.status);
          adoptedStart.put(prep?.start);
        }
        if (placed === undefined) log("release: the engine wasn't put under the home; MOSS starts its own copy");
        else { installedEngine = placed.binary; log(`release: the engine starts from the home's copy (release ${placed.release}${placed.reregistered ? ", the login item re-registered from it" : ""})`); }
      });
    }
    // MOSS's own updates: its own update files of the same release (`moss-<channel>-mac.yml`), packaged builds only, never a
    // headless or test run (no network from those). A downloaded update installs through the idle gate (`installs`), which
    // stops the engine and the host first, since MOSS's bundle may be the one the host runs from.
    if (app.isPackaged && !headless && !(typeof __MOSS_TEST_BUILD__ === "string")) {
      const say = (title: Parameters<typeof windowText>[0], body: Parameters<typeof windowText>[0], version: string, missing = "") => new Notification({ title: windowText(title, { version }), body: windowText(body, { version, missing }) }).show();
      updaterStarts = startUpdater({
        packaged: true, home, fixedPlace: runsFromImage(ownBundle()), resourcesPath: process.resourcesPath, feedPrefix: MOSS_APP_FEED_PREFIX, log,
        onReady: (version) => {
          const told = installs.ready === version ? undefined : updateNotice(attempts.cameToNothing(version), wentBack.holds(version));
          if (told !== undefined) told === "failed" ? say("moss.bots.pages.updateFailedTitle", "moss.bots.pages.updateFailed", version) : say("moss.bots.engine.update", "moss.bots.pages.update", version);
          void installs.downloaded(version);
        },
        onFound: (version) => installs.newer(version),
        onNone: () => installs.gone(),
        onCannot: (version, why, missing) => why === "place" ? say("moss.bots.pages.updatePlaceTitle", "moss.bots.pages.updatePlace", version) : say("moss.bots.pages.updateRoomTitle", missing === undefined ? "moss.bots.pages.updateRoom" : "moss.bots.pages.updateRoomBy", version, missing),
      }).then((u) => { updater = u; }).catch((err: unknown) => log(`updater: ${err instanceof Error ? err.message : String(err)}`));
    }
    startClock.at("first dial");
    void connection.start();
    const win = await opened;
    if ((typeof __MOSS_TEST_BUILD__ === "string") && args.smoke !== undefined) void runSmoke({ win, engine, file: args.smoke, log, logLines, connection });
    else if ((typeof __MOSS_TEST_BUILD__ === "string") && args.idleMeasure !== undefined) void runIdleMeasure({ win, engine, referencePicture, file: args.idleMeasure, log, logLines });
    else if ((typeof __MOSS_TEST_BUILD__ === "string") && args.render !== undefined) void runRender({ win, engine, dir: args.render, log, logLines });
    else if (typeof __MOSS_TEST_BUILD__ === "string" && !headless && process.env.MOSS_RENDER_SCENES === "native-day") void nativeDay(win, home);
  });
}

