// MOSS's release (plan §4 M-M2): the update channels and feeds, the artifacts each OS's release holds, and the
// signing and notarization commands, as pure functions the release scripts (build.ts, publish.ts) and their tests
// share. Nothing here reads a secret; `writeServedCopies` and `writeBuildCommit` are its only writes, into a build's
// output, and `writeBuildCommit` its only command (git).
//
// The feed: electron-updater's GitHub provider over this public repository's releases (electron-builder.yml's
// `publish`), the same releases the Homebrew cask and winget download from. A release is tagged v<version> and holds
// every OS's installers and update files. Two channels, as Sparkle had:
//   latest   a full release; its update files are copied to the beta names too (`writeServedCopies`: electron-builder
//            writes only the channel it is given), so a beta user takes stable releases too
//   beta     a pre-release, with beta files only; promoting it to latest adds the latest files and makes it a full
//            release (publish.ts --promote)
// electron-updater reads `<channel>-mac.yml`, `<channel>.yml` (Windows), `<channel>-linux.yml` and
// `<channel>-linux-arm64.yml` from the newest release its channel allows.
//
// A server's daemon (a `moss-core server install`, no app) updates itself from the same releases: each OS's build
// also leaves its daemon as `moss-core-<version>-<target>` and the daemon's update file `<channel>-core-<target>.yml`
// (version, file, sha512, size; packages/update-feed's `formatCoreFeed`), and the owner's release step signs both.
// Beside them go plain Bun for plugins (`moss-plugin-bun-<bun version>-<target>`, `<channel>-plugin-bun-<target>.yml`)
// and the bundled plugins (`moss-plugins-<version>-<target>.tar.gz`, `<channel>-plugins-<target>.yml`: exactly the
// tree that target's core embeds the manifest of, packed from the built app's resources/plugins).
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { closeSync, copyFileSync, existsSync, lstatSync, openSync, readdirSync, readFileSync, readSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  coreBinaryFile, coreFeedFile, formatCoreFeed, packTarball, parseCoreFeed, parsePluginBunFeed, parsePluginsFeed, pluginBunBinaryFile, pluginBunFeedFile, pluginsFeedFile,
  pluginsTarballFile, type CoreTarget, type TarballFile,
} from "../../packages/update-feed/src/index";
import { GUIDE_FILE, GUIDE_IDENTIFIER, PLUGIN_BUN, RESTRICTED_SIGN_OPTIONS, SCREEN_APP_FILE, SCREEN_IDENTIFIER } from "../bundled-binaries";
import { carriesTestBuild, TEST_BUILD_LABEL, TEST_BUILD_SENTINEL } from "../test-build";
import { CHANNELS, CORE_TARGET, channelsServed, feedFile, installersOf, type Channel, type ReleaseOs } from "./artifacts";

// The artifact table (scripts/release/artifacts.ts) is the one place that names what a release holds; the release scripts and
// their tests read it through here.
/** The engine's file name in an app (`.exe` on Windows); the other release scripts take it from here. */
export const ENGINE_NAME = "moss-core";
export const engineFile = (os: "mac" | "win" | "linux"): string => (os === "win" ? `${ENGINE_NAME}.exe` : ENGINE_NAME);

export {
  CHANNELS, CORE_TARGET, RELEASE_OSES, appFeedFile, channelsServed, coreArtifacts, engineArtifacts, expectedArtifacts, feedFile, pluginBunArtifacts, pluginsArtifacts,
  type Channel, type ReleaseOs,
} from "./artifacts";

/** The feed, as electron-builder.yml's `publish` names it. */
export const FEED = { provider: "github", owner: "waifucave", repo: "moss" } as const;

/** The installers a release holds for `os`, both apps' (the table's rows: electron-builder.yml's artifact names; the casks and winget use them). */
export function installers(version: string, os: ReleaseOs): string[] {
  return installersOf(version, os);
}

/** The file a build leaves saying which commit it was built from (publish.ts tags the release at it). */
export function buildCommitFile(os: ReleaseOs): string {
  return `BUILD-COMMIT-${os}.txt`;
}

/**
 * The checkout's commit, or a refusal: a release build (signed or not, every OS's) is of one commit, from a fully
 * clean checkout. The build reads the whole tree (the bundler reads packages/* and services/*, the plugins are staged
 * from it), so `git status --porcelain` must be empty across the repository: no edit, no staged change, no untracked
 * file. What the build itself writes is ignored by git and doesn't count.
 */
export function checkoutCommit(root: string): string {
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" });
  const commit = (head.stdout ?? "").trim();
  if (head.status !== 0 || !/^[0-9a-f]{40}$/.test(commit)) throw new Error("a release builds from a git checkout");
  const status = spawnSync("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: root, encoding: "utf8" });
  if (status.status !== 0) throw new Error("a release build couldn't read git status");
  const dirty = dirtyEntries(status.stdout ?? "");
  if (dirty.length > 0) throw new Error(`a release builds from a fully clean checkout; commit, stash or remove these first: ${dirty.slice(0, 5).join(", ")}${dirty.length > 5 ? `, and ${dirty.length - 5} more` : ""}`);
  return commit;
}

/** The entries of `git status --porcelain` output (empty for a clean checkout). */
export function dirtyEntries(porcelain: string): string[] {
  return porcelain.split("\n").map((l) => l.trimEnd()).filter((l) => l !== "");
}

/** The mark a sign-only build's BUILD-COMMIT carries on its second line (`build.ts --sign --no-notarize`): Developer
 *  ID signed, never notarized or stapled, for the Mac that built it. Nothing in the code carries it; only that file. */
export const SIGN_ONLY_LABEL = "MOSS-SIGN-ONLY-BUILD";

/** What a build's BUILD-COMMIT says it is beyond its commit: a test-marked build, a sign-only one, or (none) a release. */
export type BuildMark = "test" | "sign-only";

/** Records the commit a build came from beside its files (`buildCommitFile`). A test-marked build's says so on its
 *  second line (scripts/test-build.ts), and a sign-only build's likewise (`SIGN_ONLY_LABEL`); the release step refuses
 *  either (`testBuildCommitProblem`, `signOnlyCommitProblem`). */
export function writeBuildCommit(outDir: string, os: ReleaseOs, commit: string, mark?: BuildMark): void {
  const second = mark === "test" ? `${TEST_BUILD_LABEL}: a test build (${TEST_BUILD_SENTINEL}), never for release\n` : mark === "sign-only" ? `${SIGN_ONLY_LABEL}: a sign-only build (signed, never notarized), never for release\n` : "";
  writeFileSync(join(outDir, buildCommitFile(os)), `${commit}\n${second}`);
}

/** Why a BUILD-COMMIT file names a test-marked build, or undefined. */
export function testBuildCommitProblem(name: string, text: string): string | undefined {
  return text.includes(TEST_BUILD_LABEL) || text.includes(TEST_BUILD_SENTINEL) || /test build/i.test(text)
    ? `${name} names a test-marked build (scripts/test-build.ts): a test build is never published`
    : undefined;
}

/** Why a BUILD-COMMIT file names a sign-only build (signed, never notarized), or undefined. */
export function signOnlyCommitProblem(name: string, text: string): string | undefined {
  return text.includes(SIGN_ONLY_LABEL) || /sign[- ]only/i.test(text)
    ? `${name} names a sign-only build (build.ts --sign --no-notarize): an unnotarized build is never published`
    : undefined;
}

/** Every regular file under `dir` with its executable bit, for the tarball; a symlink or anything else throws. */
export function tarballFilesOf(dir: string): TarballFile[] {
  const out: TarballFile[] = [];
  const walk = (rel: string): void => {
    for (const name of readdirSync(rel === "" ? dir : join(dir, rel)).sort()) {
      const r = rel === "" ? name : `${rel}/${name}`;
      const st = lstatSync(join(dir, r));
      if (st.isDirectory()) walk(r);
      else if (st.isFile()) out.push({ path: r, bytes: new Uint8Array(readFileSync(join(dir, r))), executable: process.platform !== "win32" && (st.mode & 0o111) !== 0 });
      else throw new Error(`${join(dir, r)} is not a regular file: the bundled plugins' tarball holds regular files only`);
    }
  };
  walk("");
  return out;
}

/** After the build: the bundled plugins the app ships (`pluginsDir`, its resources/plugins, already held to the core's
 *  manifest) packed as `moss-plugins-<version>-<target>.tar.gz`, and its update file for each channel served. */
export function writePluginsAssets(outDir: string, version: string, os: ReleaseOs, channel: Channel, pluginsDir: string): string[] {
  const file = pluginsTarballFile(version, CORE_TARGET[os]);
  const bytes = packTarball(tarballFilesOf(pluginsDir));
  writeFileSync(join(outDir, file), bytes);
  const feed = formatCoreFeed({ version, file, sha512: sha512Base64(bytes), size: bytes.length });
  const feeds = channelsServed(channel).map((c) => pluginsFeedFile(c, CORE_TARGET[os]));
  for (const f of feeds) writeFileSync(join(outDir, f), feed);
  return [file, ...feeds];
}

/** Whether `name` is one of the bundled plugins' update files. */
export function isPluginsFeed(name: string): boolean {
  return /^(latest|beta)-plugins-[a-z0-9-]+\.yml$/.test(name);
}

/** What's wrong with the bundled plugins' update file against the tarball it names. */
export function checkPluginsFeed(text: string, version: string, read: (name: string) => Uint8Array | undefined): string[] {
  return checkCoreFeed(text, version, read, parsePluginsFeed);
}

/** After the build: plugin Bun (`binary`, the one beside the daemon in the app, signed with it on a signed macOS
 *  build) copied as `moss-plugin-bun-<bun version>-<target>`, and its update file for each channel served. */
export function writePluginBunAssets(outDir: string, os: ReleaseOs, channel: Channel, binary: string): string[] {
  const file = pluginBunBinaryFile(PLUGIN_BUN.version, CORE_TARGET[os]);
  copyFileSync(binary, join(outDir, file));
  const bytes = readFileSync(join(outDir, file));
  const feed = formatCoreFeed({ version: PLUGIN_BUN.version, file, sha512: sha512Base64(bytes), size: bytes.length });
  const feeds = channelsServed(channel).map((c) => pluginBunFeedFile(c, CORE_TARGET[os]));
  for (const f of feeds) writeFileSync(join(outDir, f), feed);
  return [file, ...feeds];
}

/** Whether `name` is one of plugin Bun's update files. */
export function isPluginBunFeed(name: string): boolean {
  return /^(latest|beta)-plugin-bun-[a-z0-9-]+\.yml$/.test(name);
}

/** What's wrong with plugin Bun's update file: its version is the daemon's Bun (PLUGIN_BUN), not the release's. */
export function checkPluginBunFeed(text: string, read: (name: string) => Uint8Array | undefined): string[] {
  try {
    parsePluginBunFeed(text);
  } catch (err) {
    return [(err as Error).message];
  }
  return checkCoreFeed(text, PLUGIN_BUN.version, read, parsePluginBunFeed);
}

/**
 * After the build: the daemon `binary` (the one inside the app, signed with it on a signed macOS build) copied as
 * `moss-core-<version>-<target>`, and its update file for each channel served. Returns the files written.
 */
export function writeCoreAssets(outDir: string, version: string, os: ReleaseOs, channel: Channel, binary: string): string[] {
  const file = coreBinaryFile(version, CORE_TARGET[os]);
  copyFileSync(binary, join(outDir, file));
  const bytes = readFileSync(join(outDir, file));
  const feed = formatCoreFeed({ version, file, sha512: sha512Base64(bytes), size: bytes.length });
  const feeds = channelsServed(channel).map((c) => coreFeedFile(c, CORE_TARGET[os]));
  for (const f of feeds) writeFileSync(join(outDir, f), feed);
  return [file, ...feeds];
}

/** What's wrong with a daemon's update file against the binary it names (`read` gives a file's bytes, or undefined). */
export function checkCoreFeed(text: string, version: string, read: (name: string) => Uint8Array | undefined, parse: (text: string) => ReturnType<typeof parseCoreFeed> = parseCoreFeed): string[] {
  let feed: ReturnType<typeof parseCoreFeed>;
  try {
    feed = parse(text);
  } catch (err) {
    return [(err as Error).message];
  }
  const problems: string[] = [];
  if (feed.version !== version) problems.push(`it is for ${feed.version}, not ${version}`);
  const bytes = read(feed.file);
  if (bytes === undefined) problems.push(`${feed.file} is missing`);
  else {
    if (sha512Base64(bytes) !== feed.sha512) problems.push(`${feed.file}'s sha512 doesn't match`);
    if (bytes.length !== feed.size) problems.push(`${feed.file}'s size is ${bytes.length}, not ${feed.size}`);
    // A test-marked core (scripts/test-build.ts) never goes into a feed.
    if (carriesTestBuild(bytes)) problems.push(`${feed.file} is a test-marked core: a test build never goes into an update feed`);
  }
  return problems;
}

/** Whether `name` is one of the daemon's update files. */
export function isCoreFeed(name: string): boolean {
  return /^(latest|beta)-core-[a-z0-9-]+\.yml$/.test(name);
}

/** After electron-builder: each update file `oses`' build wrote for `channel`, copied under the other channels it serves
 *  (`latest-mac.yml` → `beta-mac.yml`). The copies name the same files. Returns the files written. */
export function writeServedCopies(outDir: string, channel: Channel, oses: readonly ReleaseOs[]): string[] {
  const written: string[] = [];
  for (const os of oses) {
    const from = join(outDir, feedFile(channel, os));
    if (!existsSync(from)) continue;
    for (const other of channelsServed(channel).filter((c) => c !== channel)) {
      copyFileSync(from, join(outDir, feedFile(other, os)));
      written.push(feedFile(other, os));
    }
  }
  return written;
}

/** The electron-builder flag that sets the channel the update files are written for. */
export function channelArgs(channel: Channel): string[] {
  return [`-c.publish.channel=${channel}`];
}

export function parseChannel(value: string | undefined): Channel {
  if (value === undefined || !(CHANNELS as readonly string[]).includes(value)) throw new Error(`--channel takes ${CHANNELS.join(" or ")}${value === undefined ? "" : ` (not ${value})`}`);
  return value as Channel;
}

// ---- the update files ----

/** One file in an update file: electron-updater checks its SHA-512 (base64) and size. */
export interface FeedEntry {
  url: string;
  sha512: string;
  size?: number;
  blockMapSize?: number;
}

export interface UpdateInfo {
  version: string;
  files: FeedEntry[];
  path?: string;
  sha512?: string;
  releaseDate?: string;
  [key: string]: unknown;
}

export function sha512Base64(bytes: Uint8Array): string {
  return createHash("sha512").update(bytes).digest("base64");
}

export function parseUpdateInfo(text: string): UpdateInfo {
  const info = Bun.YAML.parse(text) as Partial<UpdateInfo> | null;
  if (info === null || typeof info !== "object" || typeof info.version !== "string" || !Array.isArray(info.files)) throw new Error("not an update file: it needs a version and files");
  for (const f of info.files) if (typeof f?.url !== "string" || typeof f?.sha512 !== "string") throw new Error("not an update file: each file needs a url and a sha512");
  return info as UpdateInfo;
}

export function formatUpdateInfo(info: UpdateInfo): string {
  return Bun.YAML.stringify(info, null, 2);
}

/**
 * The update file with `url`'s entry measured again from `bytes` (stapling a dmg after electron-builder wrote the
 * file changes its bytes). Its block map goes, as the block map no longer matches; the top-level `path` and `sha512`
 * follow when they name it.
 */
export function refreshEntry(info: UpdateInfo, url: string, bytes: Uint8Array): UpdateInfo {
  const sha512 = sha512Base64(bytes);
  if (!info.files.some((f) => f.url === url)) throw new Error(`the update file has no ${url}`);
  const files = info.files.map((f) => {
    if (f.url !== url) return f;
    const { blockMapSize: _gone, ...rest } = f;
    return { ...rest, sha512, size: bytes.length };
  });
  return { ...info, files, ...(info.path === url ? { sha512 } : {}) };
}

/** What an update file says of a file: its size and its SHA-512. */
export interface FileMeasure { size: number; sha512: string }

/** Measures the files of `dir` by name, each read once and a piece at a time however many update files name it: an installer is over
 *  a gigabyte, more than a small runner should hold in memory. Undefined for a file that isn't there. For files that no longer change. */
export function measuresIn(dir: string): (name: string) => FileMeasure | undefined {
  const known = new Map<string, FileMeasure | undefined>();
  return (name) => {
    if (!known.has(name)) known.set(name, existsSync(join(dir, name)) ? measureFile(join(dir, name)) : undefined);
    return known.get(name);
  };
}

function measureFile(path: string): FileMeasure {
  const hash = createHash("sha512");
  const piece = new Uint8Array(8 * 1024 * 1024);
  const fd = openSync(path, "r");
  try {
    let size = 0;
    for (let n = readSync(fd, piece); n > 0; n = readSync(fd, piece)) { hash.update(piece.subarray(0, n)); size += n; }
    return { size, sha512: hash.digest("base64") };
  } finally {
    closeSync(fd);
  }
}

/** What's wrong with an update file against the files it names (`read` gives a file's bytes or its measure, or undefined). */
export function checkUpdateInfo(info: UpdateInfo, version: string, read: (name: string) => Uint8Array | FileMeasure | undefined): string[] {
  const problems: string[] = [];
  if (info.version !== version) problems.push(`it is for ${info.version}, not ${version}`);
  for (const f of info.files) {
    const found = read(f.url);
    if (found === undefined) { problems.push(`${f.url} is missing`); continue; }
    const { size, sha512 } = found instanceof Uint8Array ? { size: found.length, sha512: sha512Base64(found) } : found;
    if (sha512 !== f.sha512) problems.push(`${f.url}'s sha512 doesn't match`);
    if (f.size !== undefined && f.size !== size) problems.push(`${f.url}'s size is ${size}, not ${f.size}`);
  }
  if (info.path !== undefined && !info.files.some((f) => f.url === info.path)) problems.push(`its path ${info.path} is not among its files`);
  return problems;
}

// ---- macOS signing and notarization ----

/** The team in a Developer ID identity's name: `Developer ID Application: <name> (<TEAMID>)`. */
export function identityTeam(identity: string): string {
  const m = /^Developer ID Application: .+ \(([A-Z0-9]{10})\)$/.exec(identity);
  if (!m) throw new Error(`a release signs with a Developer ID Application identity, named in full ("Developer ID Application: <name> (<TEAMID>)"), not ${JSON.stringify(identity)}`);
  return m[1]!;
}

/**
 * The binaries MOSS's own build puts in the app's resources, which it signs itself (electron-builder.yml's
 * `signIgnore` leaves them to it): each with the hardened runtime, a secure timestamp, its own identifier, and
 * only the entitlements it needs. The daemon is Bun, whose JIT needs `allow-jit` and, until the SIP-on check drops
 * it, `allow-unsigned-executable-memory` (scripts/moss-core.entitlements); the link sidecar is Rust and needs none;
 * plugin Bun also loads plugins' native addons; the process holder is C on libSystem and needs none. All of them are
 * inside the app that notarization submits, so each is notarized with it.
 *
 * `restrict` adds the code-signing `restrict` flag (CS_RESTRICT) to the hardened runtime. Without it any process of the
 * same user reads a non-platform process's environment through sysctl KERN_PROCARGS2 (what `ps -E` shows), and no
 * Seatbelt rule stops that without crashing Bun; with it the kernel hands such a reader no environment. The daemon and
 * the plugin Bun carry what they're started with in their environment (MOSS_PLUGIN_TOKEN, the socket, a plugin's
 * own variables), so both are restricted (scripts/verify-fd-receiver-compiled.ts, step 4, measures it on a build).
 * The flag protects SIP-on Macs and does nothing with SIP off (the kernel then hands over the environment anyway).
 * dyld already ignores DYLD_ variables for both under the hardened runtime with SIP on; `restrict` keeps that.
 */
export const RESOURCE_BINARIES = [
  { file: ENGINE_NAME, identifier: "com.waifucave.moss.core", entitlements: "scripts/moss-core.entitlements", restrict: true },
  { file: "moss-link", identifier: "com.waifucave.moss.core.link", entitlements: undefined, restrict: false },
  // The binaries that run code not the core's own (scripts/bundled-binaries.ts), never under the core's identifier:
  // plain Bun for plugins (JIT, bun:ffi, native addons), and lane A's process holder (none).
  { file: "moss-plugin-bun", identifier: "com.waifucave.moss.core.plugin-bun", entitlements: "scripts/moss-plugin-bun.entitlements", restrict: true },
  { file: "moss-process-holder", identifier: "com.waifucave.moss.core.process-holder", entitlements: undefined, restrict: false },
  // The cross-computer mount helper (native/mount/macos): fmount and a loopback listener need no entitlement. It holds the
  // mount link's token (from stdin): the hardened runtime WITHOUT get-task-allow already refuses task_for_pid to the
  // user's other processes and makes dyld ignore DYLD_* (the security review of 12-02), so restrict adds nothing here.
  // scripts/try/verify.sh holds the signed helper to having no get-task-allow; its CI job runs it signed so.
  { file: "moss-mount", identifier: "com.waifucave.moss.core.mount", entitlements: undefined, restrict: false },
  // The permission window inside the screen helper's app, signed before the app around it: it holds no permission and needs no entitlement.
  { file: `${SCREEN_APP_FILE}/${GUIDE_FILE}`, identifier: GUIDE_IDENTIFIER.dist, entitlements: undefined, restrict: false },
  // The screen helper's app (native/screen/macos), a FOLDER: codesign on its path signs the whole bundle, the executable inside under this
  // identifier. It holds the two macOS screen grants and nothing else: the hardened runtime and no entitlements at all (so no get-task-allow),
  // never the core's identity. Signed after the files beside it; the packed app lists it as `MOSS Screen.app/**/*` (the filter's name form).
  { file: SCREEN_APP_FILE, identifier: SCREEN_IDENTIFIER.dist, entitlements: undefined, restrict: false },
] as const;

/** Whether a `RESOURCE_BINARIES` entry is a folder (a signed app bundle) and not a file. */
export const isFolderBinary = (file: string): boolean => file.endsWith(".app");

/** What's wrong with a signed binary's entitlements: exactly the keys it was meant to carry (none for the sidecars and the screen app). */
export function entitlementProblems(name: string, have: readonly string[], want: readonly string[]): string[] {
  return have.join(",") === want.join(",") ? [] : [`${name} has the entitlements [${have.join(", ")}], not [${want.join(", ")}]`];
}

/** codesign's `--options` for a binary: the hardened runtime, and `restrict` where `RESOURCE_BINARIES` asks it. */
export function signOptions(o: { restrict?: boolean } = {}): string {
  return o.restrict === true ? RESTRICTED_SIGN_OPTIONS : "runtime";
}

/** codesign's timestamp argument: Apple's secure timestamp for a release build; none for a test build (a test twin is never notarized, and
 *  nothing it is used for reads the timestamp: signing it needs no round trip to Apple's timestamp service). */
export const timestampArg = (o: { testBuild?: boolean } = {}): string => (o.testBuild === true ? "--timestamp=none" : "--timestamp");

export function codesignArgs(path: string, identity: string, identifier: string, entitlements?: string, o: { restrict?: boolean; testBuild?: boolean } = {}): string[] {
  return ["codesign", "--force", "--sign", identity, "--options", signOptions(o), timestampArg(o), "--identifier", identifier,
    ...(entitlements === undefined ? [] : ["--entitlements", entitlements]), path];
}

/**
 * The owner's dev-signed alpha (`release/build.ts --sign-dev`): the same binaries signed with the owner's Apple
 * Development identity (by its SHA-1, so two same-named certificates can't make codesign guess), with the hardened
 * runtime and each binary's own identifier and entitlements, but no secure timestamp (nothing notarizes it) and an
 * explicit designated requirement on MOSS's team, `identifier "<id>" and anchor apple generic and certificate
 * leaf[subject.OU] = "<team>"`. That is the requirement the Keychain items and plugin Bun's check hold the binary to,
 * and a later Developer ID build of the same identifier satisfies it too (an Apple Development certificate's default
 * requirement names the person's certificate instead, which a Developer ID build would not meet).
 */
export function codesignDevArgs(path: string, identityHash: string, identifier: string, teamId: string, entitlements?: string, keychain?: string, o: { restrict?: boolean } = {}): string[] {
  if (!/^[0-9A-F]{40}$/i.test(identityHash)) throw new Error("a dev-signed build names its identity by its SHA-1 hash");
  return ["codesign", "--force", "--sign", identityHash, "--options", signOptions(o), "--timestamp=none", "--identifier", identifier,
    `-r=designated => ${teamRequirement(identifier, teamId)}`,
    ...(entitlements === undefined ? [] : ["--entitlements", entitlements]),
    // A keychain named for this build only (MOSS_MAC_DEV_KEYCHAIN): the identity is looked up there, and the user's
    // keychain search list is never changed for it.
    ...(keychain === undefined ? [] : ["--keychain", keychain]), path];
}

/** A binary's requirement on MOSS's team: its identifier, Apple's chain, the team's certificate. */
export function teamRequirement(identifier: string, teamId: string): string {
  return `identifier "${identifier}" and anchor apple generic and certificate leaf[subject.OU] = "${teamId}"`;
}

/** A disk image is signed without the hardened runtime (it isn't code that runs). */
export function codesignDmgArgs(path: string, identity: string, o: { testBuild?: boolean } = {}): string[] {
  return ["codesign", "--force", "--sign", identity, timestampArg(o), path];
}

/** How long one submission is waited for. Past it notarytool exits with the submission still in Apple's queue, and the build
 *  stops and says so (the service goes on with it): never a wait without end. */
export const NOTARY_WAIT = "1h";

/** notarytool with a stored profile (`xcrun notarytool store-credentials`): its credentials stay in the keychain. It answers
 *  in JSON (`readNotarySubmit`), once, when the wait ends. */
export function notarizeArgs(path: string, keychainProfile: string): string[] {
  return ["xcrun", "notarytool", "submit", path, "--keychain-profile", keychainProfile, "--wait", "--timeout", NOTARY_WAIT, "--output-format", "json"];
}

/** The notary's log of one finished submission: JSON whose `issues` name each file it refused. */
export function notaryLogArgs(id: string, keychainProfile: string): string[] {
  return ["xcrun", "notarytool", "log", id, "--keychain-profile", keychainProfile];
}

/** What one submission came to: accepted; refused (Invalid, Rejected), whose log names the files; still in the queue when
 *  the wait ended; the network gone during it; or notarytool failing before any answer (its own words kept). */
export type NotaryVerdict =
  | { kind: "accepted"; id: string }
  | { kind: "refused"; id: string; status: string }
  | { kind: "unfinished"; id: string; status: string }
  | { kind: "network"; detail: string }
  | { kind: "failed"; detail: string };

/** What a submission's log says: its summary and, per issue, `<severity>: <path>: <message>`. */
export interface NotaryLog { summary?: string; files: string[] }

// The URL loading system's words for a dropped or absent network (NSURLErrorDomain: -1001 timed out, -1003 host not found,
// -1004 can't connect, -1005 connection lost, -1009 offline, -1020 data not allowed).
const NETWORK_GONE = /NSURLErrorDomain|(^|[^\d])-10(0[1345]|09|20)(?!\d)|connection appears to be offline|network connection was lost|could not connect to the server|request timed out|not connected to the internet/i;

/** The first JSON object in `text` (a line of tool output may come before it, or pretty-printed lines after), or undefined. */
export function firstJsonObject(text: string): Record<string, unknown> | undefined {
  for (let start = text.indexOf("{"); start >= 0; start = text.indexOf("{", start + 1)) {
    let depth = 0, inString = false, escaped = false;
    for (let i = start; i < text.length; i++) {
      const c = text[i]!;
      if (inString) { if (escaped) escaped = false; else if (c === "\\") escaped = true; else if (c === "\"") inString = false; continue; }
      if (c === "\"") inString = true;
      else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) {
        try {
          const v = JSON.parse(text.slice(start, i + 1)) as unknown;
          if (v !== null && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
        } catch { /* not this brace: try the next */ }
        break;
      }
    }
  }
  return undefined;
}

const firstWords = (text: string): string => text.split("\n").map((l) => l.trim()).filter((l) => l !== "").slice(0, 3).join(" ").slice(0, 400) || "no output";

/** notarytool's answer to `notarizeArgs` (its exit status and output): what the submission came to. */
export function readNotarySubmit(status: number, out: string): NotaryVerdict {
  const json = firstJsonObject(out);
  const id = typeof json?.id === "string" ? json.id : undefined;
  const answer = typeof json?.status === "string" ? json.status : undefined;
  if (id !== undefined && answer !== undefined) {
    if (answer === "Accepted" && status === 0) return { kind: "accepted", id };
    if (answer === "Invalid" || answer === "Rejected") return { kind: "refused", id, status: answer };
    if (answer !== "Accepted") return { kind: "unfinished", id, status: answer };
  }
  return NETWORK_GONE.test(out) ? { kind: "network", detail: firstWords(out) } : { kind: "failed", detail: firstWords(out) };
}

/** A submission's log (`notaryLogArgs`' output): its summary and the files its issues name. Nothing readable: no file. */
export function readNotaryLog(text: string): NotaryLog {
  const json = firstJsonObject(text);
  const summary = typeof json?.statusSummary === "string" ? json.statusSummary : undefined;
  const issues = Array.isArray(json?.issues) ? json.issues : [];
  const files = issues.flatMap((x: unknown) => {
    if (x === null || typeof x !== "object") return [];
    const { severity, path, message } = x as Record<string, unknown>;
    return typeof path === "string" ? [`${typeof severity === "string" ? severity : "issue"}: ${path}${typeof message === "string" ? `: ${message}` : ""}`] : [];
  });
  return { ...(summary !== undefined ? { summary } : {}), files: [...new Set(files)] };
}

/** The lines a build prints when a submission isn't accepted: plain words, the file the notary names, never a hang. */
export function notaryFailureLines(what: string, v: Exclude<NotaryVerdict, { kind: "accepted" }>, log?: NotaryLog): string[] {
  switch (v.kind) {
    case "refused": {
      const head = `notarize ${what}: the notary answered ${v.status} (submission ${v.id})${log?.summary !== undefined ? `: ${log.summary}` : ""}`;
      const files = log?.files ?? [];
      return files.length > 0 ? [head, ...files.map((f) => `  ${f}`)] : [head, `  its log names no file (\`xcrun notarytool log ${v.id} --keychain-profile <profile>\` shows it whole)`];
    }
    case "unfinished":
      return [`notarize ${what}: no answer within ${NOTARY_WAIT} (submission ${v.id}, still ${v.status}): stopped here; Apple goes on with it, and a new run submits again`];
    case "network":
      return [`notarize ${what}: the network dropped during the submission (${v.detail}): nothing was published; run it again once online`];
    case "failed":
      return [`notarize ${what}: notarytool failed before any answer: ${v.detail}${/\b403\b|agreement/i.test(v.detail) ? " (a 403 can be Apple's expired developer agreement: the account holder accepts it at developer.apple.com/account)" : ""}`];
  }
}

/** One submission with its verdict: on a refusal the submission's log is fetched and the files it names are in the lines.
 *  `exec` runs a command and returns its exit status and output (the build's own runner; a stub in the tests). */
export function notarizeStep(what: string, path: string, keychainProfile: string, exec: (cmd: readonly string[]) => { status: number; out: string }): { ok: true; id: string } | { ok: false; lines: string[] } {
  const submitted = exec(notarizeArgs(path, keychainProfile));
  const v = readNotarySubmit(submitted.status, submitted.out);
  if (v.kind === "accepted") return { ok: true, id: v.id };
  return { ok: false, lines: notaryFailureLines(what, v, v.kind === "refused" ? readNotaryLog(exec(notaryLogArgs(v.id, keychainProfile)).out) : undefined) };
}

/** electron-builder notarizes each app itself (`-c.mac.notarize=true`, through @electron/notarize, which fetches the log of
 *  a refused submission and puts it in its error): the same lines, read from a build's log (the try's stamps let be), or
 *  undefined when the log holds no notarization failure. */
export function electronNotaryFailure(buildLog: string): string[] | undefined {
  const text = buildLog.split("\n").map((l) => l.replace(/^\d\d:\d\d:\d\d /, "")).join("\n");
  const at = text.indexOf("Failed to notarize via notarytool");
  if (at < 0) return undefined;
  const region = text.slice(at);
  const unexpected = region.indexOf("Failed with unexpected result");
  if (unexpected >= 0) {
    const raw = region.slice(unexpected + "Failed with unexpected result".length).replace(/^[:\s]+/, "");
    return notaryFailureLines("an app", NETWORK_GONE.test(raw.slice(0, 2000)) ? { kind: "network", detail: firstWords(raw) } : { kind: "failed", detail: firstWords(raw) });
  }
  const diag = region.indexOf("Diagnostics from notarytool log:");
  const submitted = readNotarySubmit(1, diag >= 0 ? region.slice(0, diag) : region);
  const v = submitted.kind === "accepted" ? ({ kind: "failed", detail: firstWords(region) } as const) : submitted;
  return notaryFailureLines("an app", v, diag >= 0 ? readNotaryLog(region.slice(diag + "Diagnostics from notarytool log:".length)) : undefined);
}

export interface CodeSignature {
  identifier?: string;
  teamId?: string;
  runtime: boolean;
  /** The `restrict` flag (CS_RESTRICT): see `RESOURCE_BINARIES`. */
  restrict: boolean;
  timestamped: boolean;
  adhoc: boolean;
}

/** `codesign -dvvv <path>`'s report (it writes to stderr). */
export function parseCodesignDisplay(out: string): CodeSignature {
  const field = (name: string): string | undefined => new RegExp(`^${name}=(.*)$`, "m").exec(out)?.[1]?.trim();
  const flags = /^CodeDirectory .*flags=0x[0-9a-f]+\(([^)]*)\)/m.exec(out)?.[1] ?? "";
  const team = field("TeamIdentifier");
  return {
    ...(field("Identifier") !== undefined ? { identifier: field("Identifier")! } : {}),
    ...(team !== undefined && team !== "not set" ? { teamId: team } : {}),
    runtime: flags.split(",").includes("runtime"),
    restrict: flags.split(",").includes("restrict"),
    timestamped: /^Timestamp=/m.test(out),
    adhoc: flags.split(",").includes("adhoc") || /^Signature=adhoc$/m.test(out),
  };
}

/** The entitlement keys in `codesign -d --entitlements - --xml <path>`'s plist (none when it printed none). */
export function parseEntitlementKeys(xml: string): string[] {
  return [...xml.matchAll(/<key>([^<]+)<\/key>\s*<true\s*\/>/g)].map((m) => m[1]!).sort();
}

/** The keys an entitlements file grants. */
export function entitlementsIn(plist: string): string[] {
  return parseEntitlementKeys(plist);
}

/** One file's Authenticode check, from PowerShell's `Get-AuthenticodeSignature` (`<Status>|<signer subject>`). */
export function authenticodeProblems(name: string, line: string, publisher: string): string[] {
  const [status = "", subject = ""] = line.trim().split("|");
  const problems: string[] = [];
  if (status !== "Valid") problems.push(`${name}'s Authenticode signature is ${status || "missing"}, not Valid`);
  const m = /(?:^|,\s*)CN=(?:"([^"]+)"|([^,]+))/.exec(subject);
  const cn = m?.[1] ?? m?.[2]?.trim();
  if (status === "Valid" && cn !== publisher) problems.push(`${name} is signed by ${cn ?? "(no CN)"}, not ${publisher}`);
  return problems;
}

/** The PowerShell that reports a file's Authenticode status and signer, one line, for `authenticodeProblems`. */
export function authenticodeCommand(path: string): string[] {
  const literal = path.replace(/'/g, "''");
  return ["powershell", "-NoProfile", "-NonInteractive", "-Command",
    `$s = Get-AuthenticodeSignature -LiteralPath '${literal}'; Write-Output ($s.Status.ToString() + '|' + $(if ($s.SignerCertificate) { $s.SignerCertificate.Subject } else { '' }))`];
}

/** What's wrong with one signed file for a release by `teamId` (notarization refuses each of these). A dev-signed
 *  alpha (`dev: true`) is held to the same, but for the secure timestamp: nothing notarizes it. A test build's own signatures
 *  (`testBuild: true`) are held to the Developer ID, the team, the runtime and the identifier, but for the timestamp likewise. */
export function signatureProblems(name: string, sig: CodeSignature, teamId: string, identifier?: string, o: { dev?: boolean; restrict?: boolean; testBuild?: boolean } = {}): string[] {
  const problems: string[] = [];
  if (sig.adhoc || sig.teamId === undefined) problems.push(`${name} is not signed with ${o.dev === true ? `team ${teamId}'s identity` : "a Developer ID"}`);
  else if (sig.teamId !== teamId) problems.push(`${name} is signed by team ${sig.teamId}, not ${teamId}`);
  if (!sig.runtime) problems.push(`${name} has no hardened runtime`);
  if (o.restrict === true && !sig.restrict) problems.push(`${name} isn't signed with the restrict flag (its environment would be readable by any process of the user)`);
  if (!sig.timestamped && o.dev !== true && o.testBuild !== true) problems.push(`${name} has no secure timestamp`);
  if (identifier !== undefined && sig.identifier !== identifier) problems.push(`${name}'s identifier is ${sig.identifier ?? "(none)"}, not ${identifier}`);
  return problems;
}
