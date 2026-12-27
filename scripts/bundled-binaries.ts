// The binaries that ship beside `moss-core` in resources/daemon/ and run code that is not the core's own, each
// signed under its OWN identifier and named in no Keychain ACL (the core's items trust `moss-core` alone, so
// nothing that runs bot or plugin code may share its identity):
//
//   moss-plugin-bun       plain Bun at the core's exact Bun version (`.bun-version`), for plugin code. Lane B's
//                           `pluginBun()` resolves it beside the compiled core and fails closed without it. Every OS.
//   moss-process-holder   lane A's F8 holder (macOS only): a small C `posix_spawn` with the disclaim attribute and
//                           POSIX_SPAWN_SETEXEC, the responsible process of everything a bot's command starts, so the
//                           pause can find what the command left running. Built from the installed agent runtime's
//                           `native/process-holder.c`, so it always matches the runtime that drives it.
//
//   MOSS Screen.app      the screen helper's app (macOS, Apple silicon): the Swift package native/screen/macos's `moss-screen`
//                           wrapped as an app of its own, which alone holds the two macOS screen grants. A FOLDER, signed as a
//                           bundle (the release signs it with the Developer ID under `com.waifucave.moss.screen`).
//
// `scripts/build-daemon.ts` puts all of them in dist/daemon/<target>/ beside the core; the release build, the Linux
// packages and the dev daemon take them from there (the dev daemon signs its own copies). `bundledBinaryProblems`
// is the package gate: a packaged build never ships without them, never with one signed as the core, and never falls
// back silently (to process-group tracking, for the holder).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, closeSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { inflateRawSync } from "node:zlib";
import { MOSS_TEAM_ID, PLUGIN_BUN_FILE as CORE_PLUGIN_BUN_FILE, PLUGIN_BUN_IDENTIFIER, PROCESS_HOLDER_FILE, PROCESS_HOLDER_IDENTIFIER, SCREEN_APP_FILE, SCREEN_IDENTIFIER, GUIDE_FILE, GUIDE_IDENTIFIER } from "../packages/core/src/bundled-identities";
import type { DaemonTarget } from "./build-daemon";
import { fetchWithRetry } from "./fetch-retry";
import type { ScreenPart } from "./screen-parts";

/** The Bun that `moss-plugin-bun` is: the release asset per target and its SHA-256, pinned here (not trusted from
 *  the release's own SHASUMS256.txt). `bundled-binaries.test.ts` holds `version` to `.bun-version`, so a Bun bump
 *  must re-pin these. The assets are the same builds the core compiles from (`bun-<os>-<arch>`, not `-baseline`). */
export const PLUGIN_BUN = {
  version: "1.4.4",
  assets: {
    "darwin-arm64": { asset: "bun-darwin-aarch64", sha256: "c240d7f0ccb90c263a849fcdb09b7ee62630d921348ed6aafda86b9d577bc510" },
    "linux-x64": { asset: "bun-linux-x64", sha256: "bf8ccbfb2b0b80159e0f9a6d15c55317add8077534dbc6130a3edb52fccb395c" },
    "linux-arm64": { asset: "bun-linux-aarch64", sha256: "baa6bb36f51d6e58561e02bbea825038a9df454f673d6d776e8bbf86f8c7850e" },
    "windows-x64": { asset: "bun-windows-x64", sha256: "cd2c0fccc78f3ede1f50ca827a15f063eda13d4d150a3d0674f4f6e323d864a5" },
  } satisfies Record<DaemonTarget, { asset: string; sha256: string }>,
} as const;

// One source for the names and identifiers (#234's `packages/core/src/bundled-identities.ts`): the signer here and the
// core's checker (`pluginBun()`'s requirement) read the same values.
export const PLUGIN_BUN_FILE = CORE_PLUGIN_BUN_FILE;
export const HOLDER_FILE = PROCESS_HOLDER_FILE;

/** The identifiers each is signed under: a release's, and the dev daemon's (`.dev`). Never the core's. From the core's
 *  `bundled-identities.ts`, which `pluginBun()`'s requirement check reads too. */
export const BUNDLED_IDENTIFIERS = {
  [PLUGIN_BUN_FILE]: PLUGIN_BUN_IDENTIFIER,
  [HOLDER_FILE]: PROCESS_HOLDER_IDENTIFIER,
} as const;

/** The core's own identifiers, which none of these may carry. */
export const CORE_IDENTIFIERS = ["com.waifucave.moss.core", "com.waifucave.moss.core.dev"] as const;

/** Plain Bun runs plugin code: JIT, bun:ffi and native addons (another team's code). Nothing else. */
export const PLUGIN_BUN_ENTITLEMENTS = "scripts/moss-plugin-bun.entitlements";
/** codesign's `--options` for the core and the plugin Bun wherever they're signed (a release, the dev daemon, an
 *  unsigned build's ad-hoc copy): the hardened runtime plus `restrict`, which hides their environment from other
 *  processes of the user (release/lib.ts's RESOURCE_BINARIES says why). */
export const RESTRICTED_SIGN_OPTIONS = "runtime,restrict";

/** The files beside the core a target ships (its file names, `.exe` on Windows). */
export function bundledFiles(target: DaemonTarget): string[] {
  const exe = target.startsWith("windows-") ? ".exe" : "";
  return [`${PLUGIN_BUN_FILE}${exe}`, ...(target === "darwin-arm64" ? [HOLDER_FILE] : [])];
}

/** The folders beside the core a target ships (each a signed app, staged whole). */
export function bundledFolders(target: DaemonTarget): string[] {
  return target === "darwin-arm64" ? [SCREEN_APP_FILE] : [];
}

// ---- the screen helper's app ----

export { GUIDE_FILE, GUIDE_IDENTIFIER, SCREEN_APP_FILE, SCREEN_IDENTIFIER };
/** The helper's executable inside the app (`Contents/MacOS/<this>`): the product's own name. */
export const SCREEN_EXECUTABLE = "moss-screen";
/** The permission window's product, placed at `GUIDE_FILE` inside the app. */
export const GUIDE_PRODUCT = "moss-guide";
/** The Swift package the helper is built from (relative to the repository), and the product in it. */
export const SCREEN_PACKAGE = "native/screen/macos";
/** The macOS the app asks for (the package's own floor: `Package.swift`'s `.macOS(.v14)`). */
export const SCREEN_MIN_MACOS = "14.0";
/** Whose app it is: a release's (`dist`) or the dev daemon's (`dev`, with its own identifier and display name). */
export type ScreenKind = "dist" | "dev";

/** The app's bundle identifier and display name for `kind`. */
export function screenAppNames(kind: ScreenKind): { identifier: string; name: string } {
  return { identifier: SCREEN_IDENTIFIER[kind], name: kind === "dev" ? "MOSS Screen Dev" : "MOSS Screen" };
}

/** The app's Info.plist: its identifier and name for `kind`, its executable, the release's version (the VERSION file's), no Dock icon
 *  (`LSUIElement`), macOS 14. A version that isn't a plain release number is refused, never written into the plist. */
export function screenInfoPlist(version: string, kind: ScreenKind): string {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`${JSON.stringify(version)} is not a version (the screen app takes the VERSION file's release number)`);
  const { identifier, name } = screenAppNames(kind);
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>${identifier}</string>
  <key>CFBundleName</key><string>${name}</string>
  <key>CFBundleDisplayName</key><string>${name}</string>
  <key>CFBundleExecutable</key><string>${SCREEN_EXECUTABLE}</string>
  <key>CFBundleIconFile</key><string>icon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleShortVersionString</key><string>${version}</string>
  <key>CFBundleVersion</key><string>${version}</string>
  <key>LSUIElement</key><true/>
  <key>LSMinimumSystemVersion</key><string>${SCREEN_MIN_MACOS}</string>
</dict>
</plist>
`;
}

/** Without these a release build of a Swift binary carries the builder's absolute source paths (the linker's debug map), which the release's
 *  name scan rejects: no debug info from swiftc, and `-S -x` at the link (`scripts/cowork-native-lib.ts`'s `LAUNCHER_PATH_HYGIENE_FLAGS`, measured there). */
const PATH_HYGIENE_FLAGS = ["-Xswiftc", "-gnone", "-Xlinker", "-S", "-Xlinker", "-x"] as const;

/** The helper's build: release, Apple silicon only, one of the package's products, no builder paths in it (run from the repository root). `parts`: the
 *  compiled parts linked into it, each kept though nothing in the program names it (the program looks its entry up by name). */
export function screenBuildArgs(product: string = SCREEN_EXECUTABLE, parts: readonly { name: string; object: string }[] = []): string[] {
  return ["swift", "build", "-c", "release", "--arch", "arm64", "--package-path", SCREEN_PACKAGE, "--product", product, ...PATH_HYGIENE_FLAGS,
    ...parts.flatMap((p) => [p.object, "-u", `_${partEntry(p.name)}`].flatMap((a) => ["-Xlinker", a]))];
}

/** The entry of a part built into the app (native/screen/macos/Sources/MossScreen/Part.swift looks it up by this name). */
export const partEntry = (name: string): string => `moss_part_${name}`;

/** Compiles a part: its one Swift file as a module and an object of its own, its top-level code under its entry instead of `main`. */
export function screenPartArgs(part: ScreenPart, object: string): string[] {
  return ["swiftc", "-O", "-gnone", "-target", `arm64-apple-macosx${SCREEN_MIN_MACOS}`, "-module-name", `MossPart_${part.name}`, "-emit-object", "-o", object,
    "-Xfrontend", "-entry-point-function-name", "-Xfrontend", partEntry(part.name), part.source];
}

/** Where that build put its binaries (`--arch arm64` builds under `.build/arm64-apple-macosx/`, not `.build/release`): the same configuration and architecture. */
export function screenBinPathArgs(): string[] {
  return ["swift", "build", "-c", "release", "--arch", "arm64", "--package-path", SCREEN_PACKAGE, "--show-bin-path"];
}

/** OpenSky's logo (scripts/opensky-logo.ts): the person looks for it in System Settings' lists, and drags it there from the guide. */
export const SCREEN_ICON = "assets/brand/opensky/helper.icns";

/** Lays the app out at `app` around the two built programs, replacing whatever was there: `Contents/MacOS/moss-screen`, `Contents/Helpers/moss-guide`,
 *  `Contents/Info.plist` and, given one, `Contents/Resources/icon.icns`. */
export function layOutScreenApp(app: string, built: { exe: string; guide: string }, version: string, kind: ScreenKind, icon?: string): void {
  const plist = screenInfoPlist(version, kind);
  rmSync(app, { recursive: true, force: true });
  for (const [from, to] of [[built.exe, join(app, "Contents", "MacOS", SCREEN_EXECUTABLE)], [built.guide, join(app, GUIDE_FILE)]] as const) {
    mkdirSync(dirname(to), { recursive: true });
    copyFileSync(from, to);
    chmodSync(to, 0o755);
  }
  writeFileSync(join(app, "Contents", "Info.plist"), plist);
  if (icon === undefined) return;
  mkdirSync(join(app, "Contents", "Resources"));
  copyFileSync(icon, join(app, "Contents", "Resources", "icon.icns"));
}

/** The ad hoc signature a build leaves on the app (a release or the dev daemon signs it for real): the whole bundle at once, hardened, under
 *  the profile's identifier, no entitlements. */
export function screenAdhocSignArgs(app: string, kind: ScreenKind): string[] {
  return ["codesign", "--force", "--options", "runtime", "--identifier", SCREEN_IDENTIFIER[kind], "--sign", "-", app];
}

/** The same for the permission window's program inside it, signed before the app: codesign on the app leaves an inner program's signature alone. */
export function guideAdhocSignArgs(app: string, kind: ScreenKind): string[] {
  return ["codesign", "--force", "--options", "runtime", "--identifier", GUIDE_IDENTIFIER[kind], "--sign", "-", join(app, GUIDE_FILE)];
}

/** The dev daemon's signature on it, before the app's: it holds no permission, so codesign's own requirement does. */
export function guideDevSignArgs(app: string, identityHash: string): string[] {
  if (!/^[0-9A-F]{40}$/i.test(identityHash)) throw new Error("the dev signature names its identity by its SHA-1 hash");
  return ["codesign", "--force", "--sign", identityHash, "--options", "runtime", "--timestamp=none", "--identifier", GUIDE_IDENTIFIER.dev, join(app, GUIDE_FILE)];
}

/** The dev daemon's signature on its app: the dev identity (by its SHA-1), no secure timestamp, the dev identifier, no entitlements, and a stated
 *  requirement on MOSS's team. macOS keeps the person's permission against that requirement: codesign's own for an Apple Development certificate
 *  names the certificate, so a copy signed with another one would lose it. */
export function screenDevSignArgs(app: string, identityHash: string): string[] {
  if (!/^[0-9A-F]{40}$/i.test(identityHash)) throw new Error("the dev signature names its identity by its SHA-1 hash");
  return ["codesign", "--force", "--sign", identityHash, "--options", "runtime", "--timestamp=none", "--identifier", SCREEN_IDENTIFIER.dev,
    `-r=designated => identifier "${SCREEN_IDENTIFIER.dev}" and anchor apple generic and certificate leaf[subject.OU] = "${MOSS_TEAM_ID}"`, app];
}

export interface ScreenRun { status: number | null; stdout: string; stderr: string }
const runCommand = (cmd: string[], cwd: string): ScreenRun => {
  const r = spawnSync(cmd[0]!, cmd.slice(1), { cwd, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
};

/** swift, when it can build: `/usr/bin/swift` is a stub on every Mac (it is on the PATH with no developer tools installed, and running it
 *  there asks to install them), so the answer is the stub's path only when `xcode-select -p` names an installed toolchain. */
export function findSwift(o: { which?: (name: string) => string | null; run?: (cmd: string[], cwd: string) => ScreenRun } = {}): string | null {
  const path = (o.which ?? ((n: string) => Bun.which(n)))("swift");
  if (path === null) return null;
  return (o.run ?? runCommand)(["xcode-select", "-p"], process.cwd()).status === 0 ? path : null;
}

/** Whether `bytes` hold `needle` (a path of the machine that built them, as text). */
export function holdsPath(bytes: Uint8Array, needle: string): boolean {
  return needle.length > 0 && Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).includes(needle);
}

/**
 * Builds the helper and wraps it into the app at `out`, signed ad hoc under the profile's identifier. Any earlier app at `out` is removed first
 * (a stale one is never staged). Swift missing is not an error here: it answers `{ ok: false, reason }` and the caller decides (a dev build goes
 * on without the app and says so; a release refuses). A build that runs and fails throws. macOS only (the caller checks). `holdsBuilderPath`
 * says whether the built executable names the checkout or the account's home (the release's name scan would refuse it); the caller prints it.
 */
export function buildScreenApp(o: { root: string; out: string; version: string; kind: ScreenKind; parts?: readonly ScreenPart[]; swift?: string | null; run?: (cmd: string[], cwd: string) => ScreenRun }): { ok: true; holdsBuilderPath: boolean } | { ok: false; reason: string } {
  const run = o.run ?? runCommand;
  rmSync(o.out, { recursive: true, force: true });
  const swift = o.swift === undefined ? findSwift({ run }) : o.swift;
  if (swift === null) return { ok: false, reason: "swift isn't installed on this machine" };
  const parts = (o.parts ?? []).map((part) => {
    const object = join(o.root, SCREEN_PACKAGE, ".build", "parts", `${part.name}.o`);
    mkdirSync(dirname(object), { recursive: true });
    // Named from the repository root, so the object holds no path of this machine.
    const made = run(screenPartArgs({ name: part.name, source: relative(o.root, part.source) }, relative(o.root, object)), o.root);
    if (made.status !== 0) throw new Error(`the part ${part.name} of ${SCREEN_APP_FILE} didn't compile (exit ${made.status ?? "signal"}): ${made.stderr.trim().slice(-600)}`);
    return { name: part.name, object };
  });
  for (const product of [SCREEN_EXECUTABLE, GUIDE_PRODUCT]) {
    const built = run(screenBuildArgs(product, product === SCREEN_EXECUTABLE ? parts : []), o.root);
    if (built.status !== 0) throw new Error(`swift build failed (exit ${built.status ?? "signal"}): ${built.stderr.trim().slice(-600)}`);
  }
  const where = run(screenBinPathArgs(), o.root);
  const bin = where.stdout.trim().split("\n").filter(Boolean).at(-1);
  if (where.status !== 0 || bin === undefined) throw new Error(`swift build --show-bin-path failed (exit ${where.status ?? "signal"}): ${where.stderr.trim().slice(-300)}`);
  const exe = join(bin, SCREEN_EXECUTABLE), guide = join(bin, GUIDE_PRODUCT);
  for (const f of [exe, guide]) if (!existsSync(f)) throw new Error(`swift build left no ${basename(f)} at ${bin}`);
  for (const p of parts) if (!holdsPath(new Uint8Array(readFileSync(exe)), `_${partEntry(p.name)}`)) throw new Error(`${SCREEN_APP_FILE} was built without its part ${p.name}`);
  const icon = join(o.root, SCREEN_ICON);
  layOutScreenApp(o.out, { exe, guide }, o.version, o.kind, existsSync(icon) ? icon : undefined);
  for (const args of [guideAdhocSignArgs(o.out, o.kind), screenAdhocSignArgs(o.out, o.kind)]) {
    const signed = run(args, o.root);
    if (signed.status !== 0) throw new Error(`codesign (ad hoc) of ${SCREEN_APP_FILE} failed: ${signed.stderr.trim()}`);
  }
  const holds = (f: string): boolean => { const bytes = new Uint8Array(readFileSync(f)); return [o.root, homedir()].some((p) => holdsPath(bytes, p)); };
  return { ok: true, holdsBuilderPath: holds(exe) || holds(guide) };
}

/** Copies what a build left in `built` into the stage `staged`: each file the target ships (`bundledFiles`) and each folder (`bundledFolders`, links
 *  kept as links), skipping what the build folder doesn't hold. Returns the names copied. */
export function stageBuilt(built: string, staged: string, target: DaemonTarget): string[] {
  const names: string[] = [];
  for (const f of bundledFiles(target)) if (existsSync(join(built, f))) { copyFileSync(join(built, f), join(staged, f)); names.push(f); }
  for (const d of bundledFolders(target)) if (existsSync(join(built, d))) { cpSync(join(built, d), join(staged, d), { recursive: true, verbatimSymlinks: true }); names.push(d); }
  return names;
}

/** `chmod 755` on each FILE of a stage (a folder keeps what it was copied with: its own modes are the signed bundle's). */
export function chmodStaged(dir: string): void {
  for (const f of readdirSync(dir)) {
    if (lstatSync(join(dir, f)).isFile()) chmodSync(join(dir, f), 0o755);
  }
}

/** The refusal a macOS release makes when its stage has no screen app, or undefined when it has one (or the target ships none). */
export function requiredScreenProblem(dir: string, target: DaemonTarget): string | undefined {
  if (!bundledFolders(target).includes(SCREEN_APP_FILE)) return undefined;
  return existsSync(join(dir, SCREEN_APP_FILE, "Contents", "MacOS", SCREEN_EXECUTABLE))
    ? undefined
    : `${SCREEN_APP_FILE} is missing from ${dir} (the screen helper's app: a macOS release is never built without it; build it with scripts/build-daemon.ts on a Mac with swift)`;
}

/** Whether the file at `path` starts like a Mach-O (thin, either byte order, 32 or 64 bit, or universal). */
function startsMachO(path: string): boolean {
  const fd = openSync(path, "r");
  try {
    const head = Buffer.alloc(4);
    if (readSync(fd, head, 0, 4, 0) !== 4) return false;
    return [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca, 0xcafebabf, 0xbfbafeca].includes(head.readUInt32BE(0));
  } finally {
    closeSync(fd);
  }
}

/** What's wrong with the screen app in `dir` for `kind`: not there, an executable that isn't a Mach-O, an Info.plist or a signature that names
 *  another identifier (never the core's). */
function screenAppProblems(dir: string, kind: "dist" | "dev", identifierOf: (path: string) => string | undefined): string[] {
  const app = join(dir, SCREEN_APP_FILE);
  if (!existsSync(app)) return [requiredScreenProblem(dir, "darwin-arm64")!];
  const problems: string[] = [];
  for (const rel of [`${SCREEN_APP_FILE}/Contents/MacOS/${SCREEN_EXECUTABLE}`, `${SCREEN_APP_FILE}/${GUIDE_FILE}`]) {
    if (!existsSync(join(dir, rel))) problems.push(`${rel} is missing`);
    else if (!startsMachO(join(dir, rel))) problems.push(`${rel} is not a Mach-O executable`);
  }
  // Under MOSS Screen's own identifier the window would be the program macOS asks to quit.
  const guide = existsSync(join(app, GUIDE_FILE)) ? identifierOf(join(app, GUIDE_FILE)) : GUIDE_IDENTIFIER[kind];
  if (guide !== GUIDE_IDENTIFIER[kind]) problems.push(`${SCREEN_APP_FILE}/${GUIDE_FILE} is ${guide === undefined ? "not signed" : `signed as ${guide}`}, not as ${GUIDE_IDENTIFIER[kind]}`);
  const plist = (() => { try { return readFileSync(join(app, "Contents", "Info.plist"), "utf8"); } catch { return undefined; } })();
  const named = plist === undefined ? undefined : /<key>CFBundleIdentifier<\/key>\s*<string>([^<]*)<\/string>/.exec(plist)?.[1];
  const want = SCREEN_IDENTIFIER[kind];
  if (named !== want) problems.push(`${SCREEN_APP_FILE}'s Info.plist names ${named ?? "no identifier"}, not ${want}`);
  const id = identifierOf(app);
  if (id === undefined) problems.push(`${SCREEN_APP_FILE} is not signed`);
  else if ((CORE_IDENTIFIERS as readonly string[]).includes(id)) problems.push(`${SCREEN_APP_FILE} is signed as the core (${id}): the Keychain items would trust it`);
  else if (id !== want) problems.push(`${SCREEN_APP_FILE} is signed as ${id}, not ${want}`);
  return problems;
}

/** The holder's source in the installed agent runtime (`@waifucave/clover-agent-runtime/native/process-holder.c`,
 *  SDK 0.0.70 and later), or undefined when this install's runtime has none. */
export function holderSource(root: string): string | undefined {
  try {
    const pkg = Bun.resolveSync("@waifucave/clover-agent-runtime/package.json", join(root, "packages", "core"));
    const src = join(dirname(pkg), "native", "process-holder.c");
    return existsSync(src) ? src : undefined;
  } catch {
    return undefined;
  }
}

/** Lane A's build line (darwin-arm64): libSystem only, no frameworks. */
export function holderCompileArgs(source: string, out: string): string[] {
  return ["clang", "-O2", "-Wall", "-Wextra", "-mmacosx-version-min=26.0", "-arch", "arm64", "-o", out, source];
}

/** Builds the holder into `out` and signs it ad hoc under its own identifier (a release or the dev daemon signs it
 *  for real). macOS only. */
export function buildHolder(root: string, out: string): void {
  const source = holderSource(root);
  if (source === undefined) throw new Error(`the installed agent runtime has no native/process-holder.c (it ships from SDK 0.0.70): ${HOLDER_FILE} can't be built`);
  mkdirSync(dirname(out), { recursive: true });
  const cc = spawnSync(holderCompileArgs(source, out)[0]!, holderCompileArgs(source, out).slice(1), { encoding: "utf8" });
  if (cc.status !== 0) throw new Error(`clang failed building ${HOLDER_FILE}: ${(cc.stderr ?? "").trim().slice(0, 600)}`);
  const sign = spawnSync("codesign", ["--force", "--sign", "-", "--identifier", BUNDLED_IDENTIFIERS[HOLDER_FILE].dist, "--options", "runtime", out], { encoding: "utf8" });
  if (sign.status !== 0) throw new Error(`codesign (ad hoc) of ${HOLDER_FILE} failed: ${sign.stderr.trim()}`);
}

function bunCache(env: NodeJS.ProcessEnv = process.env): string {
  if (env.MOSS_BUN_CACHE) return env.MOSS_BUN_CACHE;
  const home = env.HOME || homedir();
  if (process.platform === "darwin") return join(home, "Library", "Caches", "moss-bun");
  if (process.platform === "win32") return join(env.LOCALAPPDATA ?? join(home, "AppData", "Local"), "moss-bun");
  return join(env.XDG_CACHE_HOME ?? join(home, ".cache"), "moss-bun");
}

/** A folder spelled one way: trailing slashes stripped, and its real path when it exists. */
function plainPath(p: string): string {
  let q = p;
  while (q.length > 1 && /[\\/]$/.test(q)) q = q.slice(0, -1);
  try {
    return realpathSync(q);
  } catch {
    return q;
  }
}

/** The account's own home from the passwd entry (the shell's `~name`; os.userInfo() follows $HOME under Bun); undefined
 *  when it can't be read. */
function accountHome(): string | undefined {
  const r = spawnSync("sh", ["-c", 'eval "echo ~$(id -un)"'], { encoding: "utf8", env: { ...process.env, HOME: "/nonexistent" } });
  const home = r.status === 0 ? r.stdout.trim() : "";
  return home === "" || home.startsWith("~") ? undefined : plainPath(home);
}

/**
 * A download nobody asked for goes ahead only from the account's own HOME into the account's own default cache (as
 * scripts/pinned-bun): a throwaway HOME, or a MOSS_BUN_CACHE that is empty, mistyped or some other folder, is refused,
 * naming the existing cache folder. MOSS_BUN_DOWNLOAD=1, a MOSS_BUN_RELEASES or a CI variable says the download is meant.
 * Not asked on Windows, nor when the passwd home can't be read.
 */
function refuseUnmeantDownload(env: NodeJS.ProcessEnv, what: string): void {
  if (process.platform === "win32" || env.MOSS_BUN_DOWNLOAD === "1" || env.MOSS_BUN_RELEASES || env.CI) return;
  const real = accountHome();
  if (real === undefined) return;
  const home = env.HOME || homedir();
  const mine = plainPath(home);
  const suggest = join(real, process.platform === "darwin" ? join("Library", "Caches") : ".cache", "moss-bun");
  const own = mine === real;
  const named = env.MOSS_BUN_CACHE;
  if (!named) {
    if (own) return;
    throw new Error(`HOME is a throwaway folder and MOSS_BUN_CACHE is not set, so ${what} is not downloaded: set MOSS_BUN_CACHE to your existing cache folder (${suggest}), or MOSS_BUN_DOWNLOAD=1 to download on purpose`);
  }
  if (own) {
    const standard = process.platform === "darwin" ? join(home, "Library", "Caches", "moss-bun") : join(env.XDG_CACHE_HOME || join(home, ".cache"), "moss-bun");
    if (plainPath(named) === plainPath(standard)) return;
  }
  throw new Error(`MOSS_BUN_CACHE (${named}) does not hold ${what}: set MOSS_BUN_CACHE to your existing cache folder (${suggest}), or MOSS_BUN_DOWNLOAD=1 to download on purpose`);
}

export type Fetcher = (url: string) => Promise<Uint8Array>;
// A GitHub release host that is briefly unwell (5xx, 429) or a dropped connection is asked again, bounded (scripts/fetch-retry.ts): the daemon's build runs in the gate.
const httpFetch: Fetcher = async (url) => {
  const r = await fetchWithRetry(url, {}, { log: (line) => console.error(`plugin Bun: ${line}`) });
  if (!r.ok) throw new Error(`GET ${url}: ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
};

/**
 * The pinned Bun release zip for `target`, from the cache or the release: its BYTES, the ones checked against the
 * pinned SHA-256 (read once; never the file again, which a same-user process could swap after the check).
 */
export async function pluginBunZip(target: DaemonTarget, fetcher: Fetcher = httpFetch, cache?: string, env: NodeJS.ProcessEnv = process.env): Promise<Uint8Array> {
  cache ??= bunCache(env);
  const { asset, sha256 } = PLUGIN_BUN.assets[target];
  const zip = join(cache, PLUGIN_BUN.version, "zips", `${asset}.zip`);
  const digest = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
  if (existsSync(zip)) {
    const cached = new Uint8Array(readFileSync(zip));
    if (digest(cached) === sha256) return cached;
  }
  refuseUnmeantDownload(env, `the plugin Bun ${PLUGIN_BUN.version} zip (${asset}.zip)`);
  const base = env.MOSS_BUN_RELEASES ?? "https://github.com/oven-sh/bun/releases/download";
  const bytes = await fetcher(`${base}/bun-v${PLUGIN_BUN.version}/${asset}.zip`);
  const got = digest(bytes);
  if (got !== sha256) throw new Error(`${asset}.zip has SHA-256 ${got}, but scripts/bundled-binaries.ts pins ${sha256}: nothing staged`);
  mkdirSync(dirname(zip), { recursive: true });
  const tmp = `${zip}.${process.pid}.tmp`;
  writeFileSync(tmp, bytes);
  renameSync(tmp, zip);
  return bytes;
}

/**
 * One file of a zip, read in-process (no `tar` or `unzip`: Git Bash's GNU tar, first on a Windows runner's PATH, reads
 * `C:\…` as a remote `host:path`). Stored or deflated entries, each checked against its size and CRC-32; undefined when
 * the zip has no entry by that name. Refuses what it can't read whole: zip64, an encrypted entry, another method.
 */
export function zipEntry(zip: Uint8Array, name: string): Uint8Array | undefined {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const u16 = (o: number) => v.getUint16(o, true);
  const u32 = (o: number) => v.getUint32(o, true);
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) {
    if (u32(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("not a zip (no end-of-central-directory record)");
  const count = u16(eocd + 10), cdOffset = u32(eocd + 16);
  if (count === 0xffff || cdOffset === 0xffffffff) throw new Error("a zip64 archive, which this reader doesn't take");
  let p = cdOffset;
  for (let n = 0; n < count; n++) {
    if (p + 46 > zip.length || u32(p) !== 0x02014b50) throw new Error("a zip whose central directory doesn't read");
    const flags = u16(p + 8), method = u16(p + 10), crc = u32(p + 16), csize = u32(p + 20), usize = u32(p + 24);
    const nameLen = u16(p + 28), extraLen = u16(p + 30), commentLen = u16(p + 32), local = u32(p + 42);
    const entry = new TextDecoder().decode(zip.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (entry !== name) continue;
    if (flags & 1) throw new Error(`${name} is encrypted`);
    if (csize === 0xffffffff || usize === 0xffffffff || local === 0xffffffff) throw new Error(`${name} is a zip64 entry, which this reader doesn't take`);
    if (u32(local) !== 0x04034b50) throw new Error(`${name}'s local header doesn't read`);
    const start = local + 30 + u16(local + 26) + u16(local + 28);
    const data = zip.subarray(start, start + csize);
    if (data.length !== csize) throw new Error(`${name} is cut short`);
    let bytes: Uint8Array | undefined;
    if (method === 0) bytes = data;
    else if (method === 8) {
      // Never more than the entry says it holds: a deflate stream that inflates past it is refused, not allocated.
      try {
        bytes = new Uint8Array(inflateRawSync(data, { maxOutputLength: Math.max(1, usize) }));
      } catch {
        throw new Error(`${name} doesn't inflate to its stated size (${usize} bytes)`);
      }
    }
    if (bytes === undefined) throw new Error(`${name} is compressed with method ${method}, which this reader doesn't take`);
    if (bytes.length !== usize || (Bun.hash.crc32(bytes) >>> 0) !== crc) throw new Error(`${name} doesn't match its size and CRC-32`);
    return bytes;
  }
  return undefined;
}

/** Writes plain Bun for `target` from its release zip's checked bytes (pluginBunZip) to `out`, unpacked in-process. */
export function unpackPluginBun(zip: Uint8Array, target: DaemonTarget, out: string): void {
  const { asset } = PLUGIN_BUN.assets[target];
  const inside = `${asset}/${target.startsWith("windows-") ? "bun.exe" : "bun"}`;
  let bytes: Uint8Array | undefined;
  try {
    bytes = zipEntry(zip, inside);
  } catch (e) {
    throw new Error(`could not unpack ${asset}.zip: ${(e as Error).message}`);
  }
  if (bytes === undefined) throw new Error(`${asset}.zip holds no ${inside}`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, bytes);
  chmodSync(out, 0o755);
}

/** Stages plain Bun for `target` at `out` (`moss-plugin-bun`, `.exe` on Windows). */
export async function stagePluginBun(target: DaemonTarget, out: string, fetcher?: Fetcher): Promise<void> {
  unpackPluginBun(await pluginBunZip(target, fetcher), target, out);
  // Oven's signature names Bun; ours names moss-plugin-bun (ad hoc here; a release or the dev daemon signs it for real).
  if (target === "darwin-arm64" && process.platform === "darwin") {
    const entitlements = join(dirname(import.meta.dir), PLUGIN_BUN_ENTITLEMENTS);
    const sign = spawnSync("codesign", ["--force", "--sign", "-", "--identifier", BUNDLED_IDENTIFIERS[PLUGIN_BUN_FILE].dist, "--options", RESTRICTED_SIGN_OPTIONS, "--entitlements", entitlements, out], { encoding: "utf8" });
    if (sign.status !== 0) throw new Error(`codesign (ad hoc) of ${PLUGIN_BUN_FILE} failed: ${sign.stderr.trim()}`);
  }
}

/** `codesign -dv`'s Identifier, or undefined (not signed, or not macOS). */
export function signedIdentifier(path: string): string | undefined {
  const r = spawnSync("codesign", ["-dv", path], { encoding: "utf8" });
  return /^Identifier=(.+)$/m.exec(r.stderr ?? "")?.[1]?.trim();
}

/**
 * The package gate over a folder that holds the core (resources/daemon/, a staging folder, dist/daemon/<target>/):
 * every bundled binary is there and executable, and on macOS each is signed under its own identifier — `kind`'s, or
 * at least never the core's. With a `kind` (a release's or the dev daemon's) the screen helper's app is held to the same: present, a Mach-O
 * inside, its Info.plist and its signature naming `kind`'s identifier.
 */
export function bundledBinaryProblems(dir: string, target: DaemonTarget, opts: { kind?: "dist" | "dev"; identifierOf?: (path: string) => string | undefined } = {}): string[] {
  const problems: string[] = [];
  const identifierOf = opts.identifierOf ?? signedIdentifier;
  for (const file of bundledFiles(target)) {
    const path = join(dir, file);
    if (!existsSync(path)) {
      problems.push(`${file} is missing from ${dir}${file === HOLDER_FILE ? " (a bot's commands would fall back to process-group tracking)" : " (plugins could not run)"}`);
      continue;
    }
    if (target === "darwin-arm64") {
      const id = identifierOf(path);
      const name = file.replace(/\.exe$/, "") as keyof typeof BUNDLED_IDENTIFIERS;
      const want = opts.kind === undefined ? undefined : BUNDLED_IDENTIFIERS[name][opts.kind];
      if (id === undefined) problems.push(`${file} is not signed`);
      else if ((CORE_IDENTIFIERS as readonly string[]).includes(id)) problems.push(`${file} is signed as the core (${id}): the Keychain items would trust it`);
      else if (want !== undefined && id !== want) problems.push(`${file} is signed as ${id}, not ${want}`);
    }
  }
  // The screen helper's app, for a release or the dev daemon (a plain gate without a kind asks for the files only).
  if (target === "darwin-arm64" && opts.kind !== undefined) problems.push(...screenAppProblems(dir, opts.kind, identifierOf));
  return problems;
}
