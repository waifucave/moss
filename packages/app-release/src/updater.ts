// An app's updates (spec §3.1, plan §4 M-M2; shared by MOSS and MOSS Code since lane PK, each reading its OWN update files from
// the same release: MOSS Code's as electron-builder names them, MOSS's with `MOSS_APP_FEED_PREFIX` in front, `startUpdater`'s
// `feedPrefix`): electron-updater over the GitHub releases electron-builder publishes to
// (apps/desktop/electron-builder.yml's `publish`; the channel: `readUpdateChannel`), with one change: every update
// file it reads (`latest-mac.yml`, `beta.yml`, …) must carry a good Ed25519 signature in the `.sig` beside it,
// checked against the key the app carries (packages/update-feed), before electron-updater parses a byte of it. The
// update's own SHA-512 is in that file, so the download is trusted only once the file is: the Linux AppImage has no OS
// signature check, and a GitHub account someone else got into can't put up a release the app takes. A file that
// doesn't verify (or an app built before the key exists) makes the check fail, and the app stays as it is.
//
// The check sits in the provider's own request path (VerifiedGitHubProvider wraps its HTTP executor), so the bytes
// verified are the bytes parsed: nothing is fetched twice. Downgrades are off (a replayed older signed file can't
// roll the app back). Packaged apps only; on Linux only the AppImage updates itself (the deb and the rpm update
// through apt and dnf).
//
// The idle gate (spec §3.1: "An update waits until the daemon is between turns and no agent runs, then stops the pair,
// installs both and starts them again"): the update downloads in the background and never installs on its own at a
// quit (`autoInstallOnAppQuit` off). While one is ready, `InstallGate` asks the daemon every minute (`update.status`);
// at the first idle answer it asks `update.apply` (the daemon readies its restart and answers `now`), says
// `pair.exiting{update}`, stops the pair, waits for the daemon to go and installs, starting the new app after. The
// user's own Quit (whose question already says what would stop) installs too once the pair has stopped, without
// starting the app again. Nothing here ever installs over a running turn.
import type { RequestOptions } from "node:http";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GitHubProvider } from "electron-updater/out/providers/GitHubProvider";
import type { UpdateOutcome } from "./release";
import { verifyFeed, MOSS_APP_FEED_PREFIX, SIGNATURE_SUFFIX, type FeedVerdict } from "@waifucave/moss-update-feed";

export { MOSS_APP_FEED_PREFIX };

/** Whose update files an updater reads: MOSS Code's (no prefix) or MOSS's (`MOSS_APP_FEED_PREFIX`). */
export type FeedPrefix = "" | typeof MOSS_APP_FEED_PREFIX;

/** This app's update file names, as the release holds them (packages/update-feed's FEED_NAME): the other app's never match. */
function feedFile(prefix: FeedPrefix): RegExp {
  return prefix === "" ? /^(latest|beta)(-mac|-linux|-linux-arm64)?\.yml$/ : /^moss-(latest|beta)(-mac|-linux|-linux-arm64)?\.yml$/;
}

/** The update file a request asks for, by its URL path's last segment; undefined for anything else (the release
 *  list, the download itself, the other app's update file). */
export function feedFileOf(path: string | null | undefined, prefix: FeedPrefix = ""): string | undefined {
  if (path === null || path === undefined) return undefined;
  const name = decodeURIComponent(path.split("?")[0]!.split("/").pop() ?? "");
  return feedFile(prefix).test(name) ? name : undefined;
}

/** A `.yml` under a release's downloads that isn't one of this app's update files (`feedFileOf`), or undefined. */
export function unknownReleaseYml(path: string | null | undefined, prefix: FeedPrefix = ""): string | undefined {
  if (path === null || path === undefined) return undefined;
  const bare = path.split("?")[0]!;
  if (!bare.includes("/releases/download/")) return undefined;
  const name = decodeURIComponent(bare.split("/").pop() ?? "");
  return name.endsWith(".yml") && !feedFile(prefix).test(name) ? name : undefined;
}

export class FeedRefused extends Error {
  constructor(readonly file: string, readonly verdict: Exclude<FeedVerdict, { ok: true }>) {
    super(`the update file ${file} is refused: ${verdict.reason}`);
  }
}

interface Executor {
  request(options: RequestOptions, cancellationToken: unknown, data?: unknown): Promise<string | null | undefined>;
}

/**
 * An executor that answers as `inner` does, except that an update file's text is returned only once its `.sig`
 * (fetched through the same executor, from the same place) verifies over exactly those bytes; otherwise it throws.
 */
export function verifyingExecutor<E extends Executor>(inner: E, publicKey?: string | null, prefix: FeedPrefix = ""): E {
  return new Proxy(inner, {
    get(target, prop, receiver) {
      if (prop !== "request") return Reflect.get(target, prop, receiver);
      return async (options: RequestOptions, token: unknown, data?: unknown): Promise<string | null | undefined> => {
        // Fail closed by name: any `.yml` from a release that isn't one of the update files a signature can cover is
        // refused before it is fetched (another arch's, a custom channel's), not handed over unchecked.
        const unknown = unknownReleaseYml(options.path, prefix);
        if (unknown !== undefined) throw new FeedRefused(unknown, { ok: false, reason: "bad name" });
        const text = await target.request(options, token, data);
        const file = feedFileOf(options.path, prefix);
        if (file === undefined) return text;
        let signature: string | undefined;
        try {
          signature = (await target.request({ ...options, path: `${options.path!.split("?")[0]}${SIGNATURE_SUFFIX}` }, token)) ?? undefined;
        } catch {
          signature = undefined;
        }
        const bytes = new TextEncoder().encode(text ?? "");
        const verdict = publicKey === undefined ? verifyFeed(file, bytes, signature) : verifyFeed(file, bytes, signature, publicKey);
        if (!verdict.ok) throw new FeedRefused(file, verdict);
        return text;
      };
    },
  });
}

/** electron-updater's GitHub provider, reading update files only through `verifyingExecutor`: MOSS Code's. */
export class VerifiedGitHubProvider extends GitHubProvider {
  constructor(...args: ConstructorParameters<typeof GitHubProvider>) {
    super(...args);
    const self = this as unknown as { executor: Executor };
    self.executor = verifyingExecutor(self.executor);
  }
}

/** MOSS's: the same provider, reading `moss-<channel><os>.yml` (electron-updater names every channel file through
 *  `getCustomChannelName`, the default channel's too), verified under that name. The release, its tag and the downloads are
 *  the ones MOSS Code's updater reads: one release for everything. */
export class VerifiedMossGitHubProvider extends GitHubProvider {
  constructor(...args: ConstructorParameters<typeof GitHubProvider>) {
    super(...args);
    const self = this as unknown as { executor: Executor };
    self.executor = verifyingExecutor(self.executor, undefined, MOSS_APP_FEED_PREFIX);
  }

  protected override getCustomChannelName(channel: string): string {
    return `${MOSS_APP_FEED_PREFIX}${super.getCustomChannelName(channel)}`;
  }
}

/** The publish settings electron-builder bakes into the app (resources/app-update.yml: plain `key: value` lines). */
export function parseUpdateConfig(text: string): { owner: string; repo: string; channel: string } | undefined {
  const fields = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^([A-Za-z]+):\s*(.*?)\s*$/.exec(line);
    if (m) fields.set(m[1]!, m[2]!.replace(/^(['"])(.*)\1$/, "$2"));
  }
  const owner = fields.get("owner"), repo = fields.get("repo");
  if (fields.get("provider") !== "github" || !owner || !repo) return undefined;
  return { owner, repo, channel: fields.get("channel") || "latest" };
}

/** The sticky channel file the app owns (`<home>/update-channel`: `beta` or `latest`); settings.json belongs to the engine. */
export const UPDATE_CHANNEL_FILE = "update-channel";

/**
 * The update channel, in this order: (1) the person's `updates.channel` in `<home>/settings.json` (`beta` is beta, `stable` is latest);
 * (2) the sticky file `<home>/update-channel` (`beta` or `latest`); (3) the channel the build was baked with (app-update.yml), written to
 * that file ONCE and used from then on. So an install stays on its channel through a full release or a promoted beta, whatever the newer
 * build was baked with, and the person's own setting always wins. Known edge: a fresh install of promoted beta bytes seeds beta.
 * The app never writes settings.json.
 */
export function readUpdateChannel(home: string, baked: string = "latest"): "latest" | "beta" {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(home, "settings.json"), "utf8"));
    const set = (parsed as { updates?: { channel?: unknown } } | null)?.updates?.channel;
    if (set === "beta") return "beta";
    if (set === "stable") return "latest";
  } catch {
    // no readable settings: the sticky file
  }
  try {
    const kept = readFileSync(join(home, UPDATE_CHANNEL_FILE), "utf8").trim().toLowerCase();
    if (kept === "beta" || kept === "latest") return kept;
  } catch {
    // none yet, or unreadable: seed from the bake
  }
  const seeded = baked === "beta" ? "beta" : "latest";
  try {
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, `${UPDATE_CHANNEL_FILE}.tmp`), `${seeded}\n`, { mode: 0o600 });
    renameSync(join(home, `${UPDATE_CHANNEL_FILE}.tmp`), join(home, UPDATE_CHANNEL_FILE));
  } catch {
    // not written: the bake still decides this time
  }
  return seeded;
}

/** The part of `autoUpdater` the channel is set on. */
export interface ChannelTarget {
  channel: string | null;
  allowPrerelease: boolean;
  allowDowngrade: boolean;
}

/** Points `au` at the person's channel (read now). Beta takes the newest release of either kind (a beta is a GitHub
 *  prerelease; a full release carries both feed names); latest only full releases. Setting the channel turns downgrades
 *  on in electron-updater, so they are switched off after it: a signed older file must never take the app back. */
export function applyUpdateChannel(au: ChannelTarget, home: string, baked?: string): "latest" | "beta" {
  const channel = readUpdateChannel(home, baked);
  au.channel = channel;
  au.allowPrerelease = channel === "beta";
  au.allowDowngrade = false;
  return channel;
}

/** Whether this app updates itself: packaged, and on Linux only as an AppImage. */
export function updatesItself(packaged: boolean, platform: NodeJS.Platform, env: NodeJS.ProcessEnv): boolean {
  if (!packaged) return false;
  if (platform === "linux") return typeof env.APPIMAGE === "string" && env.APPIMAGE !== "";
  return platform === "darwin" || platform === "win32";
}

/** What installed this app, for `<home>/install.json` (packages/core's install marker): the app's own installers, or
 *  on Linux outside an AppImage a deb or rpm. Only a server install's daemon updates itself; this marker says it isn't. */
export function installKindOf(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): "app" | "package" {
  return platform === "linux" && !(typeof env.APPIMAGE === "string" && env.APPIMAGE !== "") ? "package" : "app";
}

/** Writes `<home>/install.json` when it doesn't already say `kind`. A packaged app only; never throws. */
export function writeInstallMarker(home: string, kind: "app" | "package", log: (line: string) => void): void {
  const path = join(home, "install.json");
  const text = `${JSON.stringify({ kind })}\n`;
  try {
    if (readFileSync(path, "utf8") === text) return;
  } catch {
    // none yet
  }
  try {
    mkdirSync(home, { recursive: true });
    writeFileSync(`${path}.tmp`, text, { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
  } catch (err) {
    log(`updater: install.json not written: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export const UPDATE_CHECK_MS = 4 * 60 * 60 * 1000;
/** While an update is ready, how often the app asks the daemon whether it is idle. */
export const IDLE_POLL_MS = 60_000;
/** An install that started quits the app within this (macOS's Squirrel first fetches it from electron-updater). */
export const INSTALL_QUIT_MS = 120_000;

export interface InstallGateDeps {
  /** `update.status`'s idle verdict; undefined when the daemon can't be asked (then nothing installs). */
  status(): Promise<{ idle: boolean; busy: readonly string[] } | undefined>;
  /** `update.apply`: `now` once the daemon is idle and ready for its restart. */
  apply(): Promise<"now" | "when-idle" | undefined>;
  /** `pair.exiting{update}`: the app leaves on purpose, and the pair stops with it. False when the daemon refused
   *  (no longer idle for the update) or didn't answer: nothing is stopped then. */
  exiting(): Promise<boolean>;
  /** Stops the app's side (the pair's connection, the browser, the tray) before the install. */
  stopApp(): void;
  /** Resolves once the daemon has gone (bounded), so the installer never meets its files in use. */
  daemonGone(): Promise<void>;
  /** electron-updater's quitAndInstall; `relaunch`: start the new app after (an idle install) or not (a Quit). False
   *  (or a throw) when it couldn't start the install. */
  install(relaunch: boolean): boolean;
  /** The app's side stopped but the install didn't happen: start the app again (`relaunch`), or quit with an error. */
  recover(relaunch: boolean, why: string): void;
  /** Runs `fn` once after `ms`. */
  after(ms: number, fn: () => void): void;
  /** Runs `fn` every `ms`; returns a stop. */
  every(ms: number, fn: () => void): () => void;
  log(line: string): void;
}

/** When a downloaded update installs: at the daemon's first idle moment, or at the user's Quit. */
export class InstallGate {
  #ready: string | undefined;
  #stopPolling: (() => void) | undefined;
  #checking = false;
  #installing = false;

  constructor(private readonly d: InstallGateDeps, private readonly pollMs = IDLE_POLL_MS) {}

  /** The version downloaded and waiting, if any. */
  get ready(): string | undefined {
    return this.#ready;
  }

  get installing(): boolean {
    return this.#installing;
  }

  /** An update finished downloading: ask now, then every `pollMs`, until an idle moment installs it. */
  downloaded(version: string): Promise<void> {
    this.#ready = version;
    this.#stopPolling ??= this.d.every(this.pollMs, () => void this.check());
    return this.check();
  }

  /** One poll: installs if the daemon is idle and agrees. */
  async check(): Promise<void> {
    if (this.#ready === undefined || this.#installing || this.#checking) return;
    this.#checking = true;
    try {
      const status = await this.d.status().catch(() => undefined);
      if (status === undefined) return this.d.log("updater: the daemon can't be asked whether it is idle; the update waits");
      if (!status.idle) return this.d.log(`updater: ${this.#ready} waits for an idle moment (${status.busy.join(", ") || "busy"})`);
      const at = await this.d.apply().catch(() => undefined);
      if (at !== "now") return this.d.log(`updater: the daemon isn't ready for the restart yet (${at ?? "no answer"})`);
      await this.#install(true);
    } finally {
      this.#checking = false;
    }
  }

  /** The user's Quit, after `pair.quit` stopped the pair: installs (without starting the app again) and owns the exit.
   *  False when there is nothing to install, and the caller exits as usual. */
  async quitting(): Promise<boolean> {
    if (this.#ready === undefined || this.#installing) return false;
    this.d.log(`updater: installing ${this.#ready} at the user's Quit`);
    await this.#install(false, false);
    return true;
  }

  async #install(relaunch: boolean, tellDaemon = true): Promise<void> {
    this.#installing = true;
    if (tellDaemon && !(await this.d.exiting())) {
      // The daemon wasn't idle by the time the app said it was leaving (or didn't answer): stay, and ask again later.
      this.#installing = false;
      this.d.log(`updater: the daemon refused the update's exit; ${this.#ready} waits for the next idle moment`);
      return;
    }
    this.#stopPolling?.();
    this.#stopPolling = undefined;
    this.d.log(`updater: installing ${this.#ready}${relaunch ? " now the daemon is idle" : ""}`);
    this.d.stopApp();
    await this.d.daemonGone();
    let started = false;
    try {
      started = this.d.install(relaunch);
    } catch (err) {
      this.d.log(`updater: the install threw: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (!started) return this.d.recover(relaunch, "the install didn't start");
    // An install that started quits the app; one that hasn't within INSTALL_QUIT_MS failed quietly.
    this.d.after(INSTALL_QUIT_MS, () => this.d.recover(relaunch, `the app was still running ${INSTALL_QUIT_MS / 1000} s after the install started`));
  }

  /** Stops the polling (the app is leaving for another reason). */
  stop(): void {
    this.#stopPolling?.();
    this.#stopPolling = undefined;
  }
}

/** The test-build define (scripts/test-build.ts): a string in a test-marked build, folded to false in a real one. */
declare const __MOSS_TEST_BUILD__: string | false | undefined;

export interface UpdaterDeps {
  packaged: boolean;
  /** The engine's home: the update channel is kept here (`readUpdateChannel`: the setting, else `<home>/update-channel`, else the bake once). */
  home: string;
  /** Whose update files: MOSS Code's (`""`, the default) or MOSS's (`MOSS_APP_FEED_PREFIX`). */
  feedPrefix?: FeedPrefix;
  resourcesPath: string;
  /** The update is downloaded and checked, and installs at an idle moment (`InstallGate`). */
  onReady(version: string): void;
  log(line: string): void;
  /** A test-marked build's feed seam (test-feed.ts), which the caller passes only behind the compile-time test-build define:
   *  the try's own feed on 127.0.0.1 and its own key in place of the release's, and an install that never reopens the app. */
  testFeed?: { url: string; provider: new (...args: never[]) => unknown; line: string };
}

/** The part of electron-updater's `autoUpdater` a forced check uses (a fake stands in for it in the tests). */
export interface AutoUpdaterLike {
  checkForUpdates(): Promise<{ isUpdateAvailable?: boolean; updateInfo?: { version?: string }; downloadPromise?: Promise<unknown> | null } | null | undefined>;
}

/** Whether an update check failed for want of a network (a lookup, a connection, a timeout, Chromium's `net::ERR_`). */
export function isOfflineError(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown } | null;
  const code = typeof e?.code === "string" ? e.code : "";
  const message = typeof e?.message === "string" ? e.message : "";
  return /^(ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED)$/.test(code)
    || /net::ERR_(INTERNET_DISCONNECTED|NAME_NOT_RESOLVED|NETWORK_CHANGED|CONNECTION_(REFUSED|RESET|TIMED_OUT)|TIMED_OUT)|getaddrinfo|ENOTFOUND|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN/.test(message);
}

/** A forced check: looks for an update and waits for it to download, saying which of the four things happened. */
export async function checkAndDownload(au: AutoUpdaterLike): Promise<UpdateOutcome> {
  try {
    const r = await au.checkForUpdates();
    if (r === null || r === undefined || r.isUpdateAvailable !== true) return { kind: "none" };
    await r.downloadPromise;
    return { kind: "ready", version: r.updateInfo?.version ?? "" };
  } catch (err) {
    return isOfflineError(err) ? { kind: "offline" } : { kind: "failed", why: err instanceof Error ? err.message : String(err) };
  }
}

export interface Updater {
  /** Checks now and downloads what it finds (an app behind the engine, `ReleaseCatchUp`); never installs by itself. */
  checkNow(): Promise<UpdateOutcome>;
  stop(): void;
  /** Quits and installs the downloaded update; `relaunch` starts the new app after. False when there's nothing to. */
  install(relaunch: boolean): boolean;
}

const NO_UPDATER: Updater = { checkNow: async () => ({ kind: "unavailable" }), stop: () => {}, install: () => false };

/** Starts the checks (now, then every UPDATE_CHECK_MS). A no-op where the app doesn't update itself. */
export async function startUpdater(deps: UpdaterDeps): Promise<Updater> {
  if (!updatesItself(deps.packaged, process.platform, process.env)) return NO_UPDATER;
  let config: ReturnType<typeof parseUpdateConfig>;
  try {
    config = parseUpdateConfig(readFileSync(join(deps.resourcesPath, "app-update.yml"), "utf8"));
  } catch {
    config = undefined;
  }
  // The test twin's feed seam is read behind the compile-time define at each use, so a real build folds it out whole.
  if (config === undefined && !(typeof __MOSS_TEST_BUILD__ === "string" && deps.testFeed !== undefined)) {
    deps.log("updater: no GitHub publish settings in app-update.yml; this build doesn't update itself");
    return NO_UPDATER;
  }
  const { autoUpdater } = (await import("electron-updater")).default;
  autoUpdater.logger = { info: (m: unknown) => deps.log(`updater: ${String(m)}`), warn: (m: unknown) => deps.log(`updater: ${String(m)}`), error: (m: unknown) => deps.log(`updater: ${String(m)}`), debug: () => {} };
  if (typeof __MOSS_TEST_BUILD__ === "string" && deps.testFeed !== undefined) {
    deps.log(deps.testFeed.line);
    autoUpdater.setFeedURL({ provider: "custom", updateProvider: deps.testFeed.provider, url: deps.testFeed.url } as never);
  } else {
    const updateProvider = deps.feedPrefix === MOSS_APP_FEED_PREFIX ? VerifiedMossGitHubProvider : VerifiedGitHubProvider;
    autoUpdater.setFeedURL({ provider: "custom", updateProvider, owner: config!.owner, repo: config!.repo } as never);
  }
  const baked = config?.channel ?? "latest";
  const applyChannel = (): void => { applyUpdateChannel(autoUpdater, deps.home, baked); };
  applyChannel();
  autoUpdater.autoDownload = true;
  // Never at an arbitrary quit (a crash's restart, a restart into safe mode): only through InstallGate.
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.on("update-downloaded", (info: { version: string }) => deps.onReady(info.version));
  autoUpdater.on("error", (err: Error) => deps.log(`updater: ${err.message}`));
  const check = (): void => {
    applyChannel();
    autoUpdater.checkForUpdates().catch((err: unknown) => deps.log(`updater: ${err instanceof Error ? err.message : String(err)}`));
  };
  check();
  const timer = setInterval(check, UPDATE_CHECK_MS);
  timer.unref?.();
  return {
    checkNow: () => {
      applyChannel();
      return checkAndDownload(autoUpdater as unknown as AutoUpdaterLike);
    },
    stop: () => clearInterval(timer),
    install: (asked) => {
      // The feed seam never reopens the app: Squirrel's reopen goes through Launch Services without the try's environment
      // (its temp home, its test switches), so the install happens as the app quits and the try starts the new app itself.
      const relaunch = typeof __MOSS_TEST_BUILD__ === "string" && deps.testFeed !== undefined ? false : asked;
      // macOS (Squirrel) reads this instead of quitAndInstall's arguments: relaunch, or install as the app quits.
      autoUpdater.autoRunAppAfterInstall = relaunch;
      autoUpdater.quitAndInstall(true, relaunch);
      return true;
    },
  };
}
