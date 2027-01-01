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
//
// An app that says whether somebody uses the computer (`away`: MOSS Code) restarts by itself only while nobody does. Until then
// the person decides: `press` (its window's "Relaunch to update") installs at the first idle moment and says meanwhile what it
// waits for (`stand`, told through `changed`), and a Quit installs as ever.
import type { RequestOptions } from "node:http";
import { execFileSync } from "node:child_process";
import { replaceImage } from "./appimage-update";
import { accessSync, constants, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { GitHubProvider } from "electron-updater/out/providers/GitHubProvider";
import { CancellationToken } from "electron-updater/out/types";
import { INSTALL_QUIT_MS, type UpdateOutcome } from "./release";
import { roomText, updateRoomMissing, type UpdateInfoLike } from "./room";
import { verifyFeed, MOSS_APP_FEED_PREFIX, SIGNATURE_SUFFIX, type FeedVerdict } from "@waifucave/moss-update-feed";

export { INSTALL_QUIT_MS, MOSS_APP_FEED_PREFIX };
export { InstallAttempts } from "./install-attempts";
export { updateNotice, WentBack } from "./went-back";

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

/** How long the update server may take for one answer. electron-updater's own limit waits for a "socket" event that Electron's requests never send:
 *  a server that took the connection and said nothing held the check for ever, and every later one joined it. */
export const FEED_ANSWER_MS = 60_000;
/** A download that hasn't moved for this long is given up (the next check starts it anew). */
export const DOWNLOAD_STALL_MS = 5 * 60_000;

function timedOut(what: string): Error {
  return Object.assign(new Error(`${what} (ETIMEDOUT)`), { code: "ETIMEDOUT" });
}

/** `asked`, or an error after `ms`; the request itself is ended then. */
async function within<T>(asked: Promise<T>, token: unknown, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([asked, new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(timedOut(`the update server gave no answer in ${ms / 1000} s`));
        (token as { cancel?(): void } | undefined)?.cancel?.();
      }, ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

/** GitHub lists ten tags a page in a repository's `releases.atom`, those that are no release of MOSS among them (the local model's files, a branch's
 *  mark), so well over a hundred of them can stand before the newest version. The most pages one check reads for one that holds a version: an end for a
 *  list that has none, far past the tags anybody expects. */
export const RELEASE_LIST_PAGES = 100;

/** The release list with a version in it: the first page's, or the next page's that has one (`?after=<the last tag>`), as electron-updater reads one page
 *  alone and takes a page without a version for a repository that never released. The first page again when none has: the list ended, it leads to a
 *  page already asked for, or `RELEASE_LIST_PAGES` are read. A later page that fails fails the check, unless `notesOnly` (the finished version's
 *  channel, whose version comes from `/releases/latest` and which takes only its notes from the list): there the first page's text will do. */
async function listWithVersion(first: string, path: string, ask: (path: string) => Promise<string | null | undefined>, notesOnly: boolean): Promise<string> {
  let page = first;
  const asked = new Set<string>();
  for (let n = 1; n < RELEASE_LIST_PAGES; n++) {
    const tags = [...page.matchAll(/\/releases\/tag\/([^"/]+)"/g)].map((m) => m[1]!);
    const last = tags.at(-1);
    if (last === undefined || asked.has(last) || tags.some((t) => /^v\d+\.\d+\.\d+$/.test(t))) break;
    asked.add(last);
    try {
      page = (await ask(`${path}?after=${last}`)) ?? "";
    } catch (err) {
      if (notesOnly) return first;
      throw err;
    }
  }
  return /\/releases\/tag\/v\d+\.\d+\.\d+"/.test(page) ? page : first;
}

/**
 * An executor that answers as `inner` does, except that an update file's text is returned only once its `.sig`
 * (fetched through the same executor, from the same place) verifies over exactly those bytes; otherwise it throws.
 */
export function verifyingExecutor<E extends Executor>(inner: E, publicKey?: string | null, prefix: FeedPrefix = "", answerMs = FEED_ANSWER_MS, finishedOnly: () => boolean = () => false): E {
  return new Proxy(inner, {
    get(target, prop, receiver) {
      if (prop !== "request") return Reflect.get(target, prop, receiver);
      return async (options: RequestOptions, token: unknown, data?: unknown): Promise<string | null | undefined> => {
        // Fail closed by name: any `.yml` from a release that isn't one of the update files a signature can cover is
        // refused before it is fetched (another arch's, a custom channel's), not handed over unchecked.
        const unknown = unknownReleaseYml(options.path, prefix);
        if (unknown !== undefined) throw new FeedRefused(unknown, { ok: false, reason: "bad name" });
        const text = await within(target.request(options, token, data), token, answerMs);
        const file = feedFileOf(options.path, prefix);
        if (file === undefined) {
          if (!text || !options.path?.endsWith("/releases.atom")) return text;
          // A later page has a token of its own: giving up on it must not end the check's, which the requests after the list still use.
          const later = (path: string) => {
            const own = new CancellationToken();
            return within(target.request({ ...options, path }, own), own, answerMs);
          };
          return await listWithVersion(text, options.path, later, finishedOnly());
        }
        let signature: string | undefined;
        try {
          signature = (await within(target.request({ ...options, path: `${options.path!.split("?")[0]}${SIGNATURE_SUFFIX}` }, token), token, answerMs)) ?? undefined;
        } catch (err) {
          // Refused either way. A server that can't be reached is said as that, not as a release without its signature.
          if (isOfflineError(err)) throw err;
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

/** electron-updater's GitHub provider, reading update files only through `verifyingExecutor`: MOSS Code's. The channel is read at each check
 *  (`allowPrerelease`, which `applyUpdateChannel` sets). */
export class VerifiedGitHubProvider extends GitHubProvider {
  constructor(...args: ConstructorParameters<typeof GitHubProvider>) {
    super(...args);
    const self = this as unknown as { executor: Executor };
    self.executor = verifyingExecutor(self.executor, undefined, "", FEED_ANSWER_MS, () => args[1].allowPrerelease === false);
  }
}

/** MOSS's: the same provider, reading `moss-<channel><os>.yml` (electron-updater names every channel file through
 *  `getCustomChannelName`, the default channel's too), verified under that name. The release, its tag and the downloads are
 *  the ones MOSS Code's updater reads: one release for everything. */
export class VerifiedMossGitHubProvider extends GitHubProvider {
  constructor(...args: ConstructorParameters<typeof GitHubProvider>) {
    super(...args);
    const self = this as unknown as { executor: Executor };
    self.executor = verifyingExecutor(self.executor, undefined, MOSS_APP_FEED_PREFIX, FEED_ANSWER_MS, () => args[1].allowPrerelease === false);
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

const STALL_TICK_MS = 30_000;
export const UPDATE_CHECK_MS = 4 * 60 * 60 * 1000;
/** While an update is ready, how often the app asks the daemon whether it is idle. */
export const IDLE_POLL_MS = 60_000;
/** While the person has pressed and the update waits for running work, how often the app asks: they are looking at the row. */
export const PRESSED_POLL_MS = 2_000;
/** How often in a row the engine can't be asked before the app looks whether there is one at all: ten minutes by itself, ten seconds after a press. */
export const NO_ANSWER_POLLS = 10, NO_ANSWER_PRESSED_POLLS = 5;
/** How long nobody has used this computer before an update restarts the app by itself. Long enough that a person who reads, thinks or takes
 *  a call never finds the app gone; short enough that a computer which only runs bots is current the same day. */
export const AWAY_INSTALL_MS = 30 * 60_000;

/** Where a downloaded update stands. `waiting`: the person pressed, and `busy` still runs (as `update.status` names it; empty when the engine
 *  can't be asked). */
export type UpdateStand = { kind: "none" } | { kind: "ready"; /** It waits for a press alone: the person went back from it. */ back?: true } | { kind: "waiting"; busy: readonly string[] } | { kind: "installing" };

const unsavedOnly = (busy: readonly string[]): boolean => busy.length > 0 && busy.every((b) => b.startsWith("unsaved:"));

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
  /** Resolves once the daemon's process has ended (`engineGone`; bounded), so the installer never meets its files in use. */
  daemonGone(): Promise<boolean>;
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
  /** Whether nobody uses this computer now (`AWAY_INSTALL_MS`). An app that says so installs by itself only then; one that doesn't
   *  installs at the first idle moment. */
  away?(): boolean;
  /** The one question before a pressed update ends work that isn't saved. True: go on, and `status` no longer counts it. `saidYes`: they said yes
   *  to it for this press already, so it isn't asked again (unless more is unsaved since). */
  unsavedMayGo?(saidYes: boolean): Promise<boolean>;
  /** That yes wasn't used (other work started meanwhile): what isn't saved is held again. */
  unsavedHeldAgain?(): void;
  /** `stand` changed. */
  changed?(stand: UpdateStand): void;
  /** Whether the app may install this version without being asked: false for a while after an install of it that came to nothing
   *  (`InstallAttempts`). The person's own press always may. */
  mayTry?(version: string): boolean;
  /** Whether the person went back from this version, or from a newer one (`WentBack`): then only their press installs it. */
  heldBack?(version: string): boolean;
  /** An install of this version starts now. False: it couldn't be noted, and then the app installs only when the person asked. */
  began?(version: string): boolean;
  /** It was called off before anything stopped. */
  withdrawn?(): void;
  /** Whether no engine runs (nothing answers, its process has ended): then no work of its can be cut off, and the update may be the one that mends
   *  an engine which doesn't start. Asked only after it couldn't be asked for a while. */
  engineDown?(): Promise<boolean>;
  /** Whether something of the person's is unsaved in this app, which an engine that is down can't say. */
  unsavedHere?(): boolean;
  /** The engine didn't finish stopping, so this install never began: the wait before the next try stays, but it isn't told as a failed install. */
  notBegun?(version: string): void;
}

/** When a downloaded update installs: at the person's press or their Quit, and by itself at the daemon's first idle moment (`away`). */
export class InstallGate {
  #ready: string | undefined;
  #stopPolling: (() => void) | undefined;
  #checking = false;
  #installing = false;
  #stopped = false;
  #generation = 0;
  /** The person pressed: it installs as soon as nothing runs, whoever is there. */
  #pressed = false;
  #stopQuick: (() => void) | undefined;
  #stand: UpdateStand = { kind: "none" };
  /** Said once, not every minute. */
  #saidUsed = false;
  #saidFailed = false;
  #saidUnnoted = false;
  #saidBack = false;
  /** They said yes to losing what isn't saved for this press, and an engine that keeps crashing was just alive: the yes stands until it is used. */
  #yes = false;
  /** How often in a row the engine gave no answer. */
  #unanswered = 0;

  constructor(private readonly d: InstallGateDeps, private readonly pollMs = IDLE_POLL_MS) {}

  get stand(): UpdateStand {
    return this.#stand;
  }

  /** Downloaded and offered. */
  #offers(): void {
    this.#stands({ kind: "ready", ...(this.#heldBack() ? { back: true as const } : {}) });
  }

  #heldBack(): boolean {
    return !this.#pressed && this.#ready !== undefined && this.d.heldBack?.(this.#ready) === true;
  }

  #stands(next: UpdateStand): void {
    if (JSON.stringify(next) === JSON.stringify(this.#stand)) return;
    this.#stand = next;
    this.d.changed?.(next);
  }

  /** The version downloaded and waiting, if any. */
  get ready(): string | undefined {
    return this.#ready;
  }

  get installing(): boolean {
    return this.#installing;
  }

  /** An update finished downloading: ask now, then every `pollMs`, until an idle moment installs it. */
  downloaded(version: string): Promise<void> {
    if (this.#stopped || this.#installing) return Promise.resolve();
    if (this.#ready !== version) {
      this.#generation++;
      this.#unpress();
    }
    this.#ready = version;
    if (!this.#pressed) this.#offers();
    this.#stopPolling ??= this.d.every(this.pollMs, () => void this.check());
    return this.check();
  }

  /** The person's press: installs and starts the app again, now or as soon as nothing runs. */
  press(): Promise<void> {
    if (this.#stopped || this.#ready === undefined || this.#installing || this.#pressed) return Promise.resolve();
    this.#pressed = true;
    this.d.log(`updater: the person pressed to install ${this.#ready}`);
    this.#stopQuick ??= this.d.every(PRESSED_POLL_MS, () => void this.check());
    return this.check();
  }

  /** A newer release than the downloaded one is being fetched, and its download takes the older one's place on the disk: there is nothing to
   *  install until it is here. A press was for the version it named: the newer one is offered afresh. */
  newer(version: string): void {
    if (this.#ready === undefined || this.#ready === version || this.#installing) return;
    this.d.log(`updater: ${version} takes the place of ${this.#ready}`);
    this.#ready = undefined;
    this.#generation++;
    this.#unpress();
    this.#stands({ kind: "none" });
  }

  /** Nothing is offered any more (the release was taken back, or the person changed the channel): there is nothing to install. */
  gone(): void {
    if (this.#ready === undefined || this.#installing) return;
    this.#ready = undefined;
    this.#generation++;
    this.#unpress();
    this.#stopTimers();
    this.#stands({ kind: "none" });
  }

  #unpress(): void {
    this.#pressed = false;
    if (this.#yes) this.d.unsavedHeldAgain?.();
    this.#yes = false;
    this.#stopQuick?.();
    this.#stopQuick = undefined;
  }

  /** One poll: installs if the daemon is idle and agrees. */
  async check(): Promise<void> {
    if (this.#stopped || this.#ready === undefined || this.#installing || this.#checking) return;
    if (this.#heldBack()) {
      if (!this.#saidBack) this.d.log(`updater: the person went back from ${this.#ready}; it waits for their press`);
      this.#saidBack = true;
      return;
    }
    if (!this.#pressed && this.d.mayTry?.(this.#ready) === false) {
      if (!this.#saidFailed) this.d.log(`updater: an install of ${this.#ready} came to nothing; it isn't tried again by itself yet`);
      this.#saidFailed = true;
      return;
    }
    if (!this.#pressed && this.d.away?.() === false) {
      if (!this.#saidUsed) this.d.log(`updater: ${this.#ready} waits for the person: this computer is in use`);
      this.#saidUsed = true;
      return;
    }
    this.#checking = true;
    // A check can outlive its download, the person's Quit, or the window itself.
    const generation = this.#generation;
    const stale = () => this.#stopped || this.#installing || generation !== this.#generation;
    let asked = false, keeps = false;
    try {
      const ask = () => this.d.status().catch(() => undefined);
      let status = await ask();
      if (stale()) return;
      if (this.#pressed && status?.idle === false && unsavedOnly(status.busy) && this.d.unsavedMayGo !== undefined) {
        asked = await this.d.unsavedMayGo(this.#yes);
        if (stale()) return;
        if (!asked) {
          this.#unpress();
          this.#offers();
          return this.d.log("updater: the person kept the app open; the update waits");
        }
        status = await ask();
        if (stale()) return;
      }
      if (this.#pressed && status?.idle !== true) this.#stands({ kind: "waiting", busy: status?.busy ?? [] });
      this.#unanswered = status === undefined ? this.#unanswered + 1 : 0;
      if (status === undefined) {
        keeps = this.#yes;
        const down = this.#unanswered >= (this.#pressed ? NO_ANSWER_PRESSED_POLLS : NO_ANSWER_POLLS) && await this.d.engineDown?.().catch(() => false) === true;
        if (stale()) return;
        if (!down) return this.d.log("updater: the daemon can't be asked whether it is idle; the update waits");
        if (this.d.unsavedHere?.() === true) {
          // By itself it never goes over that; after a press it is the one question, as when the engine names it.
          if (!this.#pressed || this.d.unsavedMayGo === undefined) return;
          asked = await this.d.unsavedMayGo(this.#yes);
          if (stale()) return;
          if (!asked) {
            this.#unpress();
            this.#offers();
            return this.d.log("updater: the person kept the app open; the update waits");
          }
          // They may have thought about it for a while: an engine that came up meanwhile is asked as ever. One that crashes at each start may
          // only be alive just now: their yes stands, and the next poll goes on with it.
          this.#yes = keeps = true;
          status = await ask();
          if (stale()) return;
          if (status === undefined && await this.d.engineDown?.().catch(() => false) !== true) return;
          if (stale()) return;
        }
        if (status === undefined) {
          if (!this.#noted()) return;
          this.d.log("updater: no engine runs, so nothing can be cut off");
          await this.#install(true, false);
          return;
        }
        this.#unanswered = 0;
      }
      keeps = this.#yes && unsavedOnly(status.busy);
      if (!status.idle) return this.d.log(`updater: ${this.#ready} waits for an idle moment (${status.busy.join(", ") || "busy"})`);
      // Noted before the engine is asked: once it makes ready it takes no new turn for a while.
      if (!this.#noted()) return;
      const at = await this.d.apply().catch(() => undefined);
      if (stale()) {
        if (!this.#installing) this.d.withdrawn?.();
        return;
      }
      // No answer: the engine went again just now, and the yes still stands.
      if (at === undefined) keeps = this.#yes;
      if (at !== "now") this.d.withdrawn?.();
      if (at !== "now") return this.d.log(`updater: the daemon isn't ready for the restart yet (${at ?? "no answer"})`);
      await this.#install(true);
    } finally {
      this.#checking = false;
      if (!keeps && !this.#installing) {
        if (asked || this.#yes) this.d.unsavedHeldAgain?.();
        this.#yes = false;
      }
    }
  }

  /** Notes the install that starts now; false when it can't be noted and nobody asked for it. */
  #noted(): boolean {
    if (this.d.began?.(this.#ready!) !== false || this.#pressed) return true;
    if (!this.#saidUnnoted) this.d.log("updater: the try can't be noted; nothing installs by itself until it can");
    this.#saidUnnoted = true;
    return false;
  }

  /** The user's Quit, after `pair.quit` stopped the pair: installs (without starting the app again) and owns the exit.
   *  False when there is nothing to install, and the caller exits as usual. */
  async quitting(): Promise<boolean> {
    if (this.#stopped || this.#ready === undefined || this.#installing || this.#heldBack() || this.d.mayTry?.(this.#ready) === false) return false;
    this.d.log(`updater: installing ${this.#ready} at the user's Quit`);
    this.d.began?.(this.#ready);
    await this.#install(false, false);
    return true;
  }

  async #install(relaunch: boolean, tellDaemon = true): Promise<void> {
    this.#installing = true;
    if (tellDaemon && !(await this.d.exiting())) {
      // The daemon wasn't idle by the time the app said it was leaving (or didn't answer): stay, and ask again later.
      this.#installing = false;
      this.d.withdrawn?.();
      this.d.log(`updater: the daemon refused the update's exit; ${this.#ready} waits for the next idle moment`);
      return;
    }
    this.stop();
    this.#stands({ kind: "installing" });
    this.d.log(`updater: installing ${this.#ready}${relaunch ? " now the daemon is idle" : ""}`);
    this.d.stopApp();
    if (!(await this.d.daemonGone().catch(() => false))) {
      this.d.notBegun?.(this.#ready!);
      return this.d.recover(relaunch, "the engine didn't finish stopping");
    }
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
    this.#stopped = true;
    this.#stopTimers();
  }

  #stopTimers(): void {
    this.#stopPolling?.();
    this.#stopPolling = undefined;
    this.#stopQuick?.();
    this.#stopQuick = undefined;
  }
}

/** The test-build and acceptance-build defines (scripts/test-build.ts): a string in such a build, folded to false in a real one. */
declare const __MOSS_TEST_BUILD__: string | false | undefined;
declare const __MOSS_ACCEPTANCE_BUILD__: string | false | undefined;

export interface UpdaterDeps {
  packaged: boolean;
  /** The engine's home: the update channel is kept here (`readUpdateChannel`: the setting, else `<home>/update-channel`, else the bake once). */
  home: string;
  /** Whose update files: MOSS Code's (`""`, the default) or MOSS's (`MOSS_APP_FEED_PREFIX`). */
  feedPrefix?: FeedPrefix;
  resourcesPath: string;
  /** The update is downloaded and checked, and installs at an idle moment (`InstallGate`). */
  onReady(version: string): void;
  /** A check found this release, and its download starts (or it is there already): an older one downloaded before goes. */
  onFound?(version: string): void;
  /** A check found that no newer release is offered (any more). */
  onNone?(): void;
  /** A newer release is there and this copy can't take it: it runs from a disk image (`place`), or the disk is full (`room`). Once per version and start. */
  onCannot?(version: string, why: "place" | "room", missing?: string): void;
  /** The folder this copy runs from can't be written (`runsFromImage`): nothing is downloaded, and `onCannot` says so. */
  fixedPlace?: boolean;
  log(line: string): void;
  /** A test-marked build's feed seam (test-feed.ts), which the caller passes only behind the compile-time test-build define:
   *  the try's own feed on 127.0.0.1 and its own key in place of the release's, and an install that never reopens the app. */
  testFeed?: { url: string; provider: new (...args: never[]) => unknown; line: string;
    /** The acceptance's: the feed is read, the update downloaded and checked, and in place of an install the app only ends (`ends`). It runs from
     *  source too; `config` is the file electron-updater reads its cache folder's name from there. */
    installsNothing?: { config: string; ends(): void } };
}

/** The part of electron-updater's `autoUpdater` a forced check uses (a fake stands in for it in the tests). */
export interface AutoUpdaterLike {
  checkForUpdates(): Promise<{ isUpdateAvailable?: boolean; updateInfo?: UpdateInfoLike; downloadPromise?: Promise<unknown> | null; cancellationToken?: { cancel(): void } } | null | undefined>;
  /** Starts the download of what the check found, where the check doesn't by itself (`autoDownload` off: the room is looked for first). */
  downloadUpdate?(token?: { cancel(): void }): Promise<unknown>;
}

/** Whether an update check failed for want of a network (a lookup, a connection, a timeout, Chromium's `net::ERR_`). */
export function isOfflineError(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown } | null;
  const code = typeof e?.code === "string" ? e.code : "";
  const message = typeof e?.message === "string" ? e.message : "";
  const status = (err as { statusCode?: unknown } | null)?.statusCode;
  if (status === 429 || (typeof status === "number" && status >= 500) || /HttpError: (429|5\d\d)\b/.test(message)) return true;
  return /^(ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED)$/.test(code)
    || /net::ERR_(INTERNET_DISCONNECTED|NAME_NOT_RESOLVED|NETWORK_CHANGED|NETWORK_IO_SUSPENDED|ADDRESS_UNREACHABLE|EMPTY_RESPONSE|CONTENT_LENGTH_MISMATCH|INCOMPLETE_CHUNKED_ENCODING|PROXY_CONNECTION_FAILED|TUNNEL_CONNECTION_FAILED|CONNECTION_(REFUSED|RESET|CLOSED|ABORTED|FAILED|TIMED_OUT)|TIMED_OUT)|getaddrinfo|ENOTFOUND|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN/.test(message);
}

/** Whether a download failed because the disk is full. */
export function isNoRoomError(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown } | null;
  return e?.code === "ENOSPC" || (typeof e?.message === "string" && /ENOSPC|ERR_FILE_NO_SPACE/.test(e.message));
}

/** Whether a Mac app runs from a disk image or from the read-only copy macOS makes of one just downloaded: no update can take its place there. */
export function runsFromImage(bundlePath: string, platform: NodeJS.Platform = process.platform, writable: (folder: string) => boolean = canWrite): boolean {
  if (platform !== "darwin") return false;
  return bundlePath.includes("/AppTranslocation/") || (bundlePath.startsWith("/Volumes/") && !writable(dirname(bundlePath)));
}
function canWrite(folder: string): boolean {
  try { accessSync(folder, constants.W_OK); return true; } catch { return false; }
}

/** Ends a download that stopped moving: `moved` at each step of it, `tick` at even intervals (a computer that slept isn't one that waited). */
export class StallWatch {
  #token: { cancel(): void } | undefined;
  #still = 0;
  /** The last download was ended here. */
  stalled = false;
  constructor(private readonly ticks: number) {}

  /** A download runs until `done`; one already watched stays the one that is. */
  watch(token: { cancel(): void } | undefined, done: Promise<unknown>): void {
    if (token === undefined || this.#token !== undefined) return;
    this.#token = token;
    this.#still = 0;
    this.stalled = false;
    const over = () => { this.#token = undefined; };
    done.then(over, over);
  }
  moved(): void { this.#still = 0; }
  tick(): void {
    if (this.#token === undefined || ++this.#still < this.ticks) return;
    this.stalled = true;
    this.#token.cancel();
  }
}

/** A forced check: looks for an update and waits for it to download, saying which of the four things happened. */
export async function checkAndDownload(au: AutoUpdaterLike, stalls?: StallWatch, roomFor: (info: UpdateInfoLike | undefined) => number | undefined = () => undefined): Promise<UpdateOutcome> {
  if (stalls !== undefined) stalls.stalled = false;
  try {
    const r = await au.checkForUpdates();
    if (r === null || r === undefined || r.isUpdateAvailable !== true) return { kind: "none" };
    let download = r.downloadPromise;
    if (!download && au.downloadUpdate !== undefined) {
      // Looked for before the first byte, so a full disk is said with what is missing and not found out part way.
      const missing = roomFor(r.updateInfo);
      if (missing !== undefined) return { kind: "room", missing: roomText(missing) };
      download = au.downloadUpdate(r.cancellationToken);
    }
    if (download) stalls?.watch(r.cancellationToken, download);
    await download;
    return { kind: "ready", version: r.updateInfo?.version ?? "" };
  } catch (err) {
    return isNoRoomError(err) ? { kind: "room" } : isOfflineError(err) || stalls?.stalled === true ? { kind: "offline" } : { kind: "failed", why: err instanceof Error ? err.message : String(err) };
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
  const nothing = typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string" ? deps.testFeed?.installsNothing : undefined;
  if (nothing === undefined && !updatesItself(deps.packaged, process.platform, process.env)) {
    return deps.packaged && process.platform === "linux" ? { ...NO_UPDATER, checkNow: async () => ({ kind: "packages" }) } : NO_UPDATER;
  }
  let config: ReturnType<typeof parseUpdateConfig>;
  try {
    config = parseUpdateConfig(readFileSync(join(deps.resourcesPath, "app-update.yml"), "utf8"));
  } catch {
    config = undefined;
  }
  // The test twin's feed seam is read behind the compile-time define at each use, so a real build folds it out whole.
  if (config === undefined && !((typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string") && deps.testFeed !== undefined)) {
    deps.log("updater: no GitHub publish settings in app-update.yml; this build doesn't update itself");
    return NO_UPDATER;
  }
  const electronUpdater = (await import("electron-updater")).default;
  // Keep the provider, verified download, quit and relaunch behaviour. Only
  // replace AppImageUpdater's unlink-then-move install step.
  const autoUpdater = process.platform === "linux" && nothing === undefined
    ? new class extends electronUpdater.AppImageUpdater {
        protected override doInstall(options: { isForceRunAfter: boolean }): boolean {
          const image = process.env.APPIMAGE;
          if (!image || !this.installerPath) return false;
          replaceImage(image, this.installerPath);
          const env = { ...process.env, APPIMAGE_SILENT_INSTALL: "true" };
          if (options.isForceRunAfter) void this.spawnLog(image, [], env).catch(err => this.dispatchError(err));
          else execFileSync(image, [], { env: { ...env, APPIMAGE_EXIT_AFTER_INSTALL: "true" } });
          return true;
        }
      }()
    : electronUpdater.autoUpdater;
  autoUpdater.logger = { info: (m: unknown) => deps.log(`updater: ${String(m)}`), warn: (m: unknown) => deps.log(`updater: ${String(m)}`), error: (m: unknown) => deps.log(`updater: ${String(m)}`), debug: () => {} };
  if ((typeof __MOSS_TEST_BUILD__ === "string" || typeof __MOSS_ACCEPTANCE_BUILD__ === "string") && deps.testFeed !== undefined) {
    deps.log(deps.testFeed.line);
    if (nothing !== undefined) {
      autoUpdater.forceDevUpdateConfig = true;
      autoUpdater.updateConfigPath = nothing.config;
      // Linux's updater asks for the installed program before it downloads: any file does, nothing is written over it.
      if (process.platform === "linux") process.env.APPIMAGE ??= nothing.config;
    }
    autoUpdater.setFeedURL({ provider: "custom", updateProvider: deps.testFeed.provider, url: deps.testFeed.url } as never);
  } else {
    const updateProvider = deps.feedPrefix === MOSS_APP_FEED_PREFIX ? VerifiedMossGitHubProvider : VerifiedGitHubProvider;
    autoUpdater.setFeedURL({ provider: "custom", updateProvider, owner: config!.owner, repo: config!.repo } as never);
  }
  const baked = config?.channel ?? "latest";
  const applyChannel = (): void => { applyUpdateChannel(autoUpdater, deps.home, baked); };
  applyChannel();
  // The download is started here, after the room for it was looked for.
  autoUpdater.autoDownload = false;
  const stalls = new StallWatch(DOWNLOAD_STALL_MS / STALL_TICK_MS);
  autoUpdater.on("download-progress", () => stalls.moved());
  const stallTimer = setInterval(() => stalls.tick(), STALL_TICK_MS);
  stallTimer.unref?.();
  const said = new Set<string>();
  const cannot = (version: string, why: "place" | "room", missing?: string): void => {
    if (said.has(`${why} ${version}`)) return;
    said.add(`${why} ${version}`);
    deps.log(`updater: ${version} can't be taken: ${why === "place" ? "this copy runs from a disk image" : "the disk is full"}`);
    deps.onCannot?.(version, why, missing);
  };
  let offered = "";
  autoUpdater.on("update-available", (info: { version: string }) => { offered = info.version; if (deps.fixedPlace === true) cannot(info.version, "place"); else deps.onFound?.(info.version); });
  // Never at an arbitrary quit (a crash's restart, a restart into safe mode): only through InstallGate.
  autoUpdater.autoInstallOnAppQuit = false;
  // What is downloaded already needs no room to be downloaded again (each check says it again).
  let got = "";
  autoUpdater.on("update-downloaded", (info: { version: string }) => { got = info.version; deps.onReady(info.version); });
  if (deps.onNone !== undefined) autoUpdater.on("update-not-available", () => deps.onNone!());
  autoUpdater.on("error", (err: Error) => deps.log(`updater: ${err.message}`));
  const checkOnce = async (): Promise<UpdateOutcome> => {
    applyChannel();
    const au = autoUpdater as unknown as AutoUpdaterLike;
    // A copy that can't take an update (it runs from a disk image) downloads none.
    const r = await checkAndDownload(deps.fixedPlace === true ? { checkForUpdates: () => au.checkForUpdates() } : au, stalls, (info) => info?.version === got ? undefined : updateRoomMissing(info));
    if (r.kind === "room") cannot(offered, "room", r.missing);
    return r;
  };
  const check = (): void => {
    void checkOnce().then((r) => { if (r.kind === "failed" || r.kind === "offline") deps.log(`updater: ${r.kind === "failed" ? r.why : stalls.stalled ? "the download stopped moving; the next check starts it anew" : "the update server can't be reached"}`); });
  };
  check();
  const timer = setInterval(check, UPDATE_CHECK_MS);
  timer.unref?.();
  return {
    checkNow: async () => {
      const r = await checkOnce();
      return deps.fixedPlace === true && r.kind === "ready" ? { kind: "place" } : r;
    },
    stop: () => { clearInterval(timer); clearInterval(stallTimer); },
    install: (asked) => {
      if (nothing !== undefined) {
        nothing.ends();
        return true;
      }
      // The feed seam never reopens the app: Squirrel's reopen goes through Launch Services without the try's environment
      // (its temp home, its test switches), so the install happens as the app quits and the try starts the new app itself.
      const relaunch = typeof __MOSS_TEST_BUILD__ === "string" && deps.testFeed !== undefined ? false : asked;
      // macOS (Squirrel) reads this instead of quitAndInstall's arguments: relaunch, or install as the app quits.
      autoUpdater.autoRunAppAfterInstall = relaunch;
      autoUpdater.quitAndInstall(true, relaunch);
      // Windows' and Linux's say here that nothing was started (no installer, a folder that can't be written); macOS' has no such word.
      return (autoUpdater as unknown as { quitAndInstallCalled?: boolean }).quitAndInstallCalled !== false;
    },
  };
}
