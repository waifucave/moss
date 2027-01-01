// The Linux packages (plan §4 M1) of BOTH apps (the release wave, lane RP: one release ships MOSS Code and MOSS on every system):
// the deb and the rpm, the main ones, which install the AppArmor profile Electron's
// sandbox needs on Ubuntu, and the AppImage, the fallback (spec §4). MOSS Code's are `moss-code`, MOSS's `moss` (the file names
// are the artifact table's, scripts/release/artifacts.ts); MOSS's are built from the same stage right after MOSS Code's, and carry
// MOSS Code's app as the background host in resources/host (apps/moss/scripts/host-helper.mjs). Each holds the app, and the daemon,
// moss-core, with its link sidecar, moss-link (native/link, lane H), beside it in its resources/daemon/ (on x64 also the screen
// helper, moss-screen, and its notices: native/screen/linux), where
// E-M1's app starts the daemon and the daemon its sidecar. The dmg and the Windows installer come with E-M1's app;
// signing and updates are M2.
//
//   bun scripts/build-packages.ts [--arch x64|arm64[,…]] [--formats deb,rpm,AppImage] [--channel latest|beta] [--check] [--allow-ci-artifacts] [--dry-run] [--require-keyring]
//
// Linux only: electron-builder makes the deb and the rpm with fpm, and the rpm needs rpmbuild (`apt-get install rpm`).
// An architecture builds on its own machine (CI runs one job per architecture): moss-link is Rust with ring's C,
// and cargo builds it for the machine it is on. It:
//   1. stages the bundled plugins (the committed files under plugins/) and measures them, then builds the daemon for
//      linux-<arch> (scripts/build-daemon.ts) with that manifest compiled in, and moss-link (`cargo build --release
//      --locked`)
//      (on x64 also the X11 screen helper, `cargo build --release --locked --bin moss-screen` in native/screen/linux: pure Rust,
//      nothing linked; the system's libopenh264 and libva are only opened at run time and no package carries them)
//   2. stages both in apps/desktop/out/daemon/, where electron-builder.yml's extraResources picks them up
//   3. builds the app (apps/desktop's `build`) once, and packages it: electron-builder --linux <formats> --<arch>
//   4. with --check, opens each package and checks it holds the daemon, the sidecar, the AppArmor profile and
//      packaging/linux's scripts, with sound file modes: the app, the daemon and the sidecar root's and 0755, nothing
//      world-writable, nothing set-user-ID (`checkPackage`); on x64 also moss-screen (0755) and its notices (0644)
// Output: apps/desktop/out/dist/. Nothing is signed, published or installed.
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { daemonOutput, runScriptLine, type DaemonTarget } from "./build-daemon";
import { bundledBinaryProblems, bundledFiles } from "./bundled-binaries";
import { LICENSES_DIR, licencesProblems, makeNotices, NOTICES_FILE } from "./release/desktop-notices";
import { localModelProblems, STAGED_LOCAL_MODEL, stageLocalModel } from "./local-model";
import { runNameScan } from "./release/name-scan";
import { keyringProblem } from "./release/linux-repo";
import { sealProblems } from "./seal-bun-doors";
import { testBuildMarkerProblems } from "./test-build";
import { channelArgs, checkoutCommit, parseChannel, writeBuildCommit, writeCoreAssets, writePluginBunAssets, writePluginsAssets, writeServedCopies, type Channel } from "./release/lib";
import { builtArtifactProblems, installerName, INSTALLER_ROWS, type AppKey, type ReleaseOs } from "./release/artifacts";
import { hostTreeProblems, moveMossOutputs, mossServedCopies, samePayloadProblems } from "./release/two-apps";
import { buildBundledPlugins, bundledPluginsProblems, STAGED_PLUGINS, walkTree, writeStagedManifest } from "./release/bundled-plugins";
import { BUNDLED_MANIFEST_FILE, type BundledManifest } from "../packages/core/src/bundled-plugins-dir";

export const LINUX_ARCHES = ["x64", "arm64"] as const;
export type LinuxArch = (typeof LINUX_ARCHES)[number];
export const LINUX_FORMATS = ["deb", "rpm", "AppImage"] as const;
export type LinuxFormat = (typeof LINUX_FORMATS)[number];

export interface BuildPackagesArgs {
  arches: LinuxArch[];
  formats: LinuxFormat[];
  channel: Channel;
  check: boolean;
  /** `--allow-ci-artifacts`: the bundled plugins may stage a CI-artifact declaration (default: refused, as in a release). */
  allowCiArtifacts?: boolean;
  dryRun: boolean;
}

function listOf<T extends string>(flag: string, value: string | undefined, allowed: readonly T[]): T[] {
  const list = (value ?? "").split(",").filter(Boolean);
  const unknown = list.filter((v) => !allowed.includes(v as T));
  if (list.length === 0 || unknown.length > 0) throw new Error(`${flag} takes some of ${allowed.join(", ")}${unknown.length > 0 ? ` (not ${unknown.join(", ")})` : ""}`);
  return [...new Set(list as T[])];
}

/** `hostArch` is this machine's (`process.arch`), passed in so the parse stays pure. Another machine's architecture
 *  is refused but for --dry-run: moss-link builds for the machine it is on. */
export function parseBuildPackagesArgs(argv: readonly string[], hostArch: string): BuildPackagesArgs {
  let arches: LinuxArch[] | undefined;
  let formats: LinuxFormat[] = [...LINUX_FORMATS];
  let channel: Channel = "latest";
  let check = false;
  let dryRun = false;
  let allowCiArtifacts = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const value = (name: string): string | undefined => (a === name ? argv[++i] : a.slice(name.length + 1));
    if (a === "--check") check = true;
    else if (a === "--allow-ci-artifacts") allowCiArtifacts = true;
    else if (a === "--dry-run") dryRun = true;
    else if (a === "--arch" || a.startsWith("--arch=")) arches = listOf("--arch", value("--arch"), LINUX_ARCHES);
    else if (a === "--formats" || a.startsWith("--formats=")) formats = listOf("--formats", value("--formats"), LINUX_FORMATS);
    else if (a === "--channel" || a.startsWith("--channel=")) channel = parseChannel(value("--channel"));
    else throw new Error(`unknown argument ${a} (usage: build-packages [--arch x64|arm64[,…]] [--formats deb,rpm,AppImage] [--channel latest|beta] [--check] [--allow-ci-artifacts] [--dry-run])`);
  }
  if (arches === undefined) {
    if (!LINUX_ARCHES.includes(hostArch as LinuxArch)) throw new Error(`this machine is ${hostArch}: name an architecture with --arch`);
    arches = [hostArch as LinuxArch];
  }
  const foreign = arches.filter((a) => a !== hostArch);
  if (!dryRun && foreign.length > 0) throw new Error(`this machine is ${hostArch}: build ${foreign.join(", ")} on ${foreign.length === 1 ? "a machine" : "machines"} of ${foreign.length === 1 ? "that architecture" : "those architectures"} (moss-link, the link sidecar, builds for the machine it is on)`);
  return { arches, formats, channel, check, ...(allowCiArtifacts ? { allowCiArtifacts } : {}), dryRun };
}

/** The package gate's row on the staged engine: a deb, rpm or AppImage never carries a test-marked core
 *  (`build:daemon --test-build` makes one for linux-x64, for the compiled-engine acceptance job only): the core must carry
 *  neither the test-build label nor the test-only code (scripts/test-build.ts). */
export function packagedCoreProblems(core: Uint8Array): string[] {
  return testBuildMarkerProblems("the staged moss-core", core, false).map((p) => `${p}: a package never carries a test-marked core`);
}

export function daemonTargetFor(arch: LinuxArch): DaemonTarget {
  return arch === "x64" ? "linux-x64" : "linux-arm64";
}

/** Debian's and RPM's names for an architecture, as electron-builder writes them into file names. */
export function packageArchNames(arch: LinuxArch): { deb: string; rpm: string; appImage: string } {
  return arch === "x64" ? { deb: "amd64", rpm: "x86_64", appImage: "x86_64" } : { deb: "arm64", rpm: "aarch64", appImage: "arm64" };
}

/** The electron-builder command for one architecture, run in apps/desktop: never publishing, with the update files
 *  written for `channel` (scripts/release/lib.ts). The product name is "MOSS Code" everywhere but on Linux, where
 *  electron-builder installs under /opt/<product name> and names the executable's folder after it: a name with a space
 *  would make /opt/MOSS Code, so Linux builds take `moss-code` (the launcher entry's own Name stays "MOSS Code",
 *  electron-builder.yml's `desktop.entry`). */
export function electronBuilderArgs(arch: LinuxArch, formats: readonly LinuxFormat[], channel: Channel = "latest", app: AppKey = "code"): string[] {
  return ["electron-builder", "--linux", ...formats, `--${arch}`, "--publish", "never", `-c.productName=${LINUX_PACKAGES[app].product}`, ...channelArgs(channel)];
}

/** What each app's Linux packages install and hold. `product` is the `-c.productName` the Linux build runs with (it names /opt/<product>);
 *  `executable` the app's own program there; `host` the program the engine's host task or unit starts (`--moss-program=host`): MOSS
 *  Code's own executable, and for MOSS the copy of MOSS Code it carries (resources/host/moss-host). */
export const LINUX_PACKAGES: Readonly<Record<AppKey, { product: string; executable: string; host: string; dir: string }>> = {
  code: { product: "moss-code", executable: "moss-code", host: "moss-code", dir: "apps/desktop" },
  moss: { product: "moss", executable: "moss-app", host: "resources/host/moss-host", dir: "apps/moss" },
};

/** The folder electron-builder lays an architecture's unpacked app in, in its output folder. */
export function unpackedDir(arch: LinuxArch): string {
  return arch === "x64" ? "linux-unpacked" : `linux-${arch}-unpacked`;
}

/** The link sidecar's build (native/link), relative to the repo root: one for this machine. */
export const LINK_BUILD = ["cargo", "build", "--release", "--locked", "--manifest-path", "native/link/Cargo.toml"] as const;
export const LINK_OUTPUT = "native/link/target/release/moss-link";

/** The cross-computer mount launcher (native/mount, moss-mount), Linux only: built for this machine like the link sidecar, and
 *  installed beside the daemon at a fixed root-owned path, the one path its AppArmor entry (packaging/linux/apparmor-profile)
 *  grants a user namespace. The engine runs it from there, never from a copy. The AppImage carries the file too (every
 *  Linux target stages it), but nothing inside an AppImage is root-owned: the runtime's root-owned-stage rule and
 *  AppArmor refuse it at run time, so an AppImage has no live folders of other computers. */
export const MOUNT_BUILD = ["cargo", "build", "--release", "--locked", "--manifest-path", "native/mount/Cargo.toml"] as const;
export const MOUNT_OUTPUT = "native/mount/target/release/moss-mount";

/** The screen helper on Linux x64 (native/screen/linux, `moss-screen` for X11: pure Rust, no C library linked; libopenh264 and libva are only
 *  opened from the system at run time and never shipped). Built on the x64 machine like the sidecars above, under the same path scrub, and
 *  staged beside the daemon with its third-party notices. arm64 neither builds nor ships it yet (the engine treats it as optional);
 *  every x64 package must hold it, so a package build never goes on without it. `--bin`: the crate's other binary, a CI harness, is not built. */
export const SCREEN_LINUX_BUILD = ["cargo", "build", "--release", "--locked", "--manifest-path", "native/screen/linux/Cargo.toml", "--bin", "moss-screen"] as const;
export const SCREEN_LINUX_OUTPUT = "native/screen/linux/target/release/moss-screen";
export const SCREEN_LINUX_NOTICES = "native/screen/linux/THIRD-PARTY-NOTICES.txt";
/** The helper's file name beside the daemon, and its notices' (named for it, since the daemon folder holds other programs' files). */
export const SCREEN_LINUX_FILE = "moss-screen";
export const SCREEN_LINUX_NOTICES_FILE = "moss-screen-THIRD-PARTY-NOTICES.txt";

/** What the stage holds of the screen helper for `arch`: its repo-relative source, its name in the stage, its mode. None on arm64. */
export function stagedScreenFiles(arch: LinuxArch): Array<{ from: string; to: string; mode: number }> {
  return arch === "x64"
    ? [{ from: SCREEN_LINUX_OUTPUT, to: SCREEN_LINUX_FILE, mode: 0o755 }, { from: SCREEN_LINUX_NOTICES, to: SCREEN_LINUX_NOTICES_FILE, mode: 0o644 }]
    : [];
}

/** The unpacked app both the AppImage and the packages are made from (its `resources/`): on x64 it holds the helper 0755 and its notices 0644. */
export function unpackedScreenProblems(resources: string, arch: LinuxArch, fs: { exists: (path: string) => boolean; modeOf: (path: string) => number }): string[] {
  const problems: string[] = [];
  for (const f of stagedScreenFiles(arch)) {
    const path = join(resources, "daemon", f.to);
    if (!fs.exists(path)) { problems.push(`${path} is missing`); continue; }
    const mode = fs.modeOf(path) & 0o777;
    if (mode !== f.mode) problems.push(`${path} is ${mode.toString(8)}, not ${f.mode.toString(8)}`);
  }
  return problems;
}

/** The mount helper on macOS (native/mount/macos, one Go binary with cgo), built in that folder: go.mod and go.sum as
 *  committed (`-mod=readonly`), the toolchain installed (`GOTOOLCHAIN=local`: nothing fetched or switched), no paths of
 *  this machine in the binary (`-trimpath`). scripts/release/build.ts runs it for a macOS build. */
export const MOUNT_MAC_DIR = "native/mount/macos";
export const MOUNT_MAC_BUILD = ["go", "build", "-mod=readonly", "-trimpath", "-o", "moss-mount", "."] as const;
export const MOUNT_MAC_OUTPUT = "native/mount/macos/moss-mount";
export function mountMacEnv(env: Record<string, string | undefined>): Record<string, string | undefined> {
  return { ...env, CGO_ENABLED: "1", GOTOOLCHAIN: "local", GOFLAGS: "-mod=readonly" };
}

/** Why the installed Go can't build the macOS mount helper (none, or older than go.mod's `go` line), or undefined. A
 *  macOS package without the helper has no live folders of other computers, so a build never goes on without it. */
export function goProblem(goVersionOutput: string | undefined, goMod: string): string | undefined {
  const want = /^go (\d+)\.(\d+)(?:\.(\d+))?\s*$/m.exec(goMod);
  if (!want) return "native/mount/macos/go.mod names no Go version";
  if (goVersionOutput === undefined) return `the macOS mount helper needs Go ${want.slice(1).filter(Boolean).join(".")} or newer, and no \`go\` is on this machine's PATH: install it (CI pins it by go.mod) and build again`;
  const have = /go(\d+)\.(\d+)(?:\.(\d+))?/.exec(goVersionOutput);
  if (!have) return `\`go version\` said something this build can't read: ${goVersionOutput.trim().slice(0, 120)}`;
  const n = (m: RegExpExecArray) => [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)];
  const [a, b] = [n(have), n(want)];
  const older = a[0]! < b[0]! || (a[0] === b[0] && (a[1]! < b[1]! || (a[1] === b[1] && a[2]! < b[2]!)));
  return older ? `the macOS mount helper needs Go ${b.join(".")} or newer (native/mount/macos/go.mod); this machine has ${a.join(".")}` : undefined;
}

/** The terminal's pseudo-console helper on Windows (native/conpty, moss-conpty.exe), relative to the repo root: built for the
 *  machine it is on, like the link sidecar, and staged beside the daemon by the Windows release build only. */
export const CONPTY_BUILD = ["cargo", "build", "--release", "--locked", "--manifest-path", "native/conpty/Cargo.toml"] as const;
export const CONPTY_OUTPUT = "native/conpty/target/release/moss-conpty.exe";

/** The screen helper on Windows x64 (native/screen/windows, `moss-screen.exe`: DXGI, Media Foundation, SendInput; the C runtime linked in by
 *  `linkBuildEnv`, which also scrubs the paths). Built on the Windows runner and staged beside the engine with its third-party notices
 *  (named for it, as on Linux) by the Windows release build only. `--bin`: the crate's other binary, a CI harness, is not built. */
export const SCREEN_WIN_BUILD = ["cargo", "build", "--release", "--locked", "--manifest-path", "native/screen/windows/Cargo.toml", "--bin", "moss-screen"] as const;
export const SCREEN_WIN_OUTPUT = "native/screen/windows/target/release/moss-screen.exe";
export const SCREEN_WIN_NOTICES = "native/screen/windows/THIRD-PARTY-NOTICES.txt";
export const SCREEN_WIN_FILE = "moss-screen.exe";

/** What the Windows stage holds of the screen helper: its repo-relative source and its name beside the engine. */
export function stagedWinScreenFiles(): Array<{ from: string; to: string }> {
  return [{ from: SCREEN_WIN_OUTPUT, to: SCREEN_WIN_FILE }, { from: SCREEN_WIN_NOTICES, to: SCREEN_LINUX_NOTICES_FILE }];
}

/** The sandbox's launcher on Windows (vendor/srt-win, the pinned source with MOSS's patches), built by scripts/build-srt-win.ps1 and staged beside the
 *  engine by the Windows release build only: the engine's first-run setup copies it to the protected folder (`sandbox first-run`). */
export const SRT_WIN_BUILD = ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "scripts/build-srt-win.ps1"] as const;
export const SRT_WIN_OUTPUT = "vendor/srt-win/srt-win.exe";

/**
 * The privacy scrub for the sidecar's build: a Rust binary keeps the absolute paths of the sources it was built from
 * (for panic messages), which on the owner's Mac name their home folder. They are remapped to fixed names: the
 * home folder to /home, the cargo home to /cargo, the checkout to /moss. Any RUSTFLAGS already set come first. On Windows the
 * C runtime is linked in (`+crt-static`).
 */
export function linkBuildEnv(env: Record<string, string | undefined>, root: string, platform: NodeJS.Platform = process.platform): Record<string, string | undefined> {
  const home = env.HOME ?? env.USERPROFILE;
  const cargoHome = env.CARGO_HOME ?? (home === undefined ? undefined : join(home, ".cargo"));
  // rustc takes the last remapping that matches, so the home folder comes first and the paths inside it after.
  const remaps = [
    ...(home === undefined ? [] : [`--remap-path-prefix=${home}=/home`]),
    ...(cargoHome === undefined ? [] : [`--remap-path-prefix=${cargoHome}=/cargo`]),
    `--remap-path-prefix=${root}=/moss`,
    // Windows: the C runtime linked in (as srt-win is), so moss-link.exe and moss-conpty.exe import no VCRUNTIME140.dll: the
    // package ships no Microsoft redistributable, and a computer without one still starts them (scripts/release/win-imports.ts checks it).
    ...(platform === "win32" ? ["-Ctarget-feature=+crt-static"] : []),
  ];
  // CARGO_ENCODED_RUSTFLAGS, one flag per 0x1f: a path with a space (the owner's checkout has one) stays one flag.
  // Flags already set (either form) come first; RUSTFLAGS is then dropped, as cargo would ignore it.
  const before = env.CARGO_ENCODED_RUSTFLAGS ? env.CARGO_ENCODED_RUSTFLAGS.split("\x1f") : (env.RUSTFLAGS ?? "").split(" ").filter(Boolean);
  const { RUSTFLAGS: _dropped, ...rest } = env;
  return { ...rest, CARGO_ENCODED_RUSTFLAGS: [...before, ...remaps].join("\x1f") };
}

/** What a package of `app` must hold: the daemon, its link sidecar beside it, the AppArmor profile in the app's resources, and
 *  each bundled top-level plugin's manifest in resources/plugins (the registry's `bundledDirs`); MOSS also its host. */
export function requiredFiles(app: AppKey, arch?: LinuxArch): string[] {
  const root = `/opt/${LINUX_PACKAGES[app].product}`;
  return [
    `${root}/resources/daemon/moss-core`, `${root}/resources/daemon/moss-link`, `${root}/resources/daemon/moss-plugin-bun`,
    `${root}/resources/daemon/moss-mount`, `${root}/resources/apparmor-profile`, `${root}/${LINUX_PACKAGES[app].executable}`,
    `${root}/resources/plugins/moss/moss.json`, `${root}/resources/plugins/alpha/moss.json`, `${root}/resources/${LICENSES_DIR}/${NOTICES_FILE}`,
    ...(app === "moss" ? [`${root}/resources/host/moss-host`, `${root}/resources/host/resources/app.asar`] : []),
    // An x64 package carries the screen helper and its notices; with no architecture named, the base set above.
    ...(arch === undefined ? [] : stagedScreenFiles(arch)).map((f) => `${root}/resources/daemon/${f.to}`),
  ];
}
/** MOSS Code's, the original constants (the tests and `moss-code`'s checks read these). */
export const REQUIRED_FILES = requiredFiles("code");
/** What its after-install script must do: link `moss` to the daemon's command line (packaging/linux/after-install.sh). */
export const AFTER_INSTALL_MARK = "/opt/moss-code/resources/daemon/moss-core";

/** The executables a package runs as root's files: the app, the daemon and the sidecar, `rwxr-xr-x root root`; MOSS's host too. */
export function executablesOf(app: AppKey, arch?: LinuxArch): string[] {
  const root = `/opt/${LINUX_PACKAGES[app].product}`;
  return [`${root}/${LINUX_PACKAGES[app].executable}`, `${root}/resources/daemon/moss-core`, `${root}/resources/daemon/moss-link`, `${root}/resources/daemon/moss-plugin-bun`, `${root}/resources/daemon/moss-mount`, ...(app === "moss" ? [`${root}/resources/host/moss-host`] : []), ...(arch === "x64" ? [`${root}/resources/daemon/${SCREEN_LINUX_FILE}`] : [])];
}

/** A library the system provides and no package carries: the screen helper opens libopenh264 and libva from the system at run time. */
export const SYSTEM_LIBRARY = /^(libopenh264|libva(-[a-z0-9]+)?)\.so(\.|$)/;
export const EXECUTABLES = executablesOf("code");

export interface PackageEntry {
  mode: string;
  owner: string;
  group: string;
  path: string;
  /** A deb's entry that is a hard link to another file of the package. */
  link?: true;
}

/**
 * One package's long file listing, parsed: `dpkg-deb -c` (`-rwxr-xr-x root/root 100 2026-11-05 12:00 ./opt/moss-code/moss-code`)
 * or `rpm -qlvp` (`-rwxr-xr-x 1 root root 100 Nov  5 12:00 /opt/moss-code/moss-code`). A link's ` -> target` is dropped.
 */
export function parseListing(format: "deb" | "rpm", listing: string): PackageEntry[] {
  const line = format === "deb"
    ? /^(\S{10})\s+([^/\s]+)\/(\S+)\s+\d+\s+\S+\s+\S+\s+\.?(\/.*?)(?: -> .*| link to .*)?$/
    : /^(\S{10})\s+\d+\s+(\S+)\s+(\S+)\s+\d+\s+\S+\s+\d+\s+\S+\s+(\/.*?)(?: -> .*)?$/;
  const entries: PackageEntry[] = [];
  for (const raw of listing.split("\n")) {
    const m = line.exec(raw.trim());
    // A deb names a hard link `h…` (the host's files that are MOSS's own): a plain file with the same rights.
    if (m) entries.push({ mode: m[1]!.replace(/^h/, "-"), owner: m[2]!, group: m[3]!, path: m[4]!.replace(/\/$/, "") || "/", ...(m[1]!.startsWith("h") ? { link: true } : {}) });
  }
  return entries;
}

const isRoot = (name: string): boolean => name === "root" || name === "0";

/**
 * The problems with one package, from its long file listing (`dpkg-deb -c`, `rpm -qlvp`) and its scripts (`dpkg-deb -I …
 * postinst`, `rpm -qp --scripts`). An empty list is a good package: it holds the daemon, the sidecar and the AppArmor
 * profile, the app, the daemon and the sidecar are `rwxr-xr-x` and root's, nothing is world-writable (links aside), and nothing is set-user-ID
 * or set-group-ID (chrome-sandbox gets its set-user-ID bit from the after-install script, only where it needs one).
 */
export function checkPackage(format: "deb" | "rpm", listing: string, scripts: string, app: AppKey = "code", arch?: LinuxArch): string[] {
  const entries = parseListing(format, listing);
  const byPath = new Map(entries.map((e) => [e.path, e]));
  const problems = requiredFiles(app, arch).filter((f) => !byPath.has(f)).map((f) => `${format}: ${f} is missing`);
  for (const path of executablesOf(app, arch)) {
    const e = byPath.get(path);
    if (e !== undefined && (e.mode !== "-rwxr-xr-x" || !isRoot(e.owner) || !isRoot(e.group))) problems.push(`${format}: ${path} is ${e.mode} ${e.owner}/${e.group}, not -rwxr-xr-x root/root`);
  }
  // The helper's notices (an x64 package): a plain file, root's.
  if (arch === "x64") {
    const path = `/opt/${LINUX_PACKAGES[app].product}/resources/daemon/${SCREEN_LINUX_NOTICES_FILE}`;
    const e = byPath.get(path);
    if (e !== undefined && (e.mode !== "-rw-r--r--" || !isRoot(e.owner) || !isRoot(e.group))) problems.push(`${format}: ${path} is ${e.mode} ${e.owner}/${e.group}, not -rw-r--r-- root/root`);
  }
  for (const e of entries) {
    if (SYSTEM_LIBRARY.test(e.path.split("/").at(-1)!)) problems.push(`${format}: ${e.path} is a library the system provides (libopenh264, libva): a package never carries it`);
    if (!e.mode.startsWith("l") && e.mode[8] === "w") problems.push(`${format}: ${e.path} is world-writable (${e.mode})`);
    if (/[sS]/.test(e.mode[3]! + e.mode[6]!)) problems.push(`${format}: ${e.path} is set-user-ID or set-group-ID (${e.mode})`);
  }
  // MOSS and the host it carries are one program: the deb holds it once (apps/moss/scripts/host-helper.mjs, `linkHostFiles`). An rpm's listing
  // doesn't say.
  const same = ["/opt/moss/moss-app", "/opt/moss/resources/host/moss-host"].map((path) => byPath.get(path));
  if (format === "deb" && app === "moss" && same.every((e) => e !== undefined) && !same.some((e) => e!.link === true))
    problems.push("deb: MOSS and the host it carries are the same program, and it is packed twice");
  const mark = `/opt/${LINUX_PACKAGES[app].product}/resources/daemon/moss-core`;
  if (!scripts.includes(mark)) problems.push(`${format}: its after-install script is not packaging/linux/after-install.sh (no ${mark})`);
  if (!scripts.includes("apparmor_parser")) problems.push(`${format}: its scripts never load the AppArmor profile`);
  return problems;
}

/** What OpenSky works Linux's apps with (plugins/moss/plugins/opensky-browser): each package recommends it, and none requires it. */
export const COMPUTER_USE_PACKAGES = {
  deb: ["python3-gi", "gir1.2-atspi-2.0", "gir1.2-gtk-3.0", "xdotool", "xclip"],
  rpm: ["python3-gobject", "xdotool", "xclip"],
} as const;

/** The problems with one package's relations: `dpkg-deb -f … Recommends` and `Depends`, or `rpm -qp --recommends` and `--requires`. */
export function checkRecommended(format: "deb" | "rpm", recommends: string, requires: string): string[] {
  const names = (text: string): Set<string> => new Set(text.split(/[,|\n]/).map((part) => part.trim().split(/[\s(]/)[0]!).filter((name) => name !== ""));
  const [wanted, needed] = [names(recommends), names(requires)];
  return COMPUTER_USE_PACKAGES[format].flatMap((name) => [
    ...(wanted.has(name) ? [] : [`${format}: it doesn't recommend ${name}`]),
    ...(needed.has(name) ? [`${format}: it requires ${name}, which it should only recommend`] : []),
  ]);
}

function run(cmd: string[], cwd: string): { status: number; stdout: string } {
  const r = spawnSync(cmd[0]!, cmd.slice(1), { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, env: { ...process.env } });
  if (r.error !== undefined) return { status: 127, stdout: `${r.error.message}` };
  return { status: r.status ?? 1, stdout: `${r.stdout ?? ""}${r.status === 0 ? "" : r.stderr ?? ""}` };
}

/** The files each architecture's packages must be, by the artifact table, and what each deb and rpm holds (`checkPackage`). */
function checkBuilt(outDir: string, arch: LinuxArch, formats: readonly LinuxFormat[]): string[] {
  const files = existsSync(outDir) ? readdirSync(outDir) : [];
  const os: ReleaseOs = arch === "x64" ? "linux-x64" : "linux-arm64";
  const version = (JSON.parse(readFileSync(join(outDir, "..", "..", "package.json"), "utf8")) as { version: string }).version;
  const problems: string[] = [];
  for (const row of INSTALLER_ROWS.filter((r) => r.os === os && formats.includes(r.kind as LinuxFormat))) {
    const file = installerName(row, version);
    if (!files.includes(file)) { problems.push(`${row.kind} (${arch}, ${row.app}): no ${file} in ${outDir}`); continue; }
    const path = join(outDir, file);
    console.log(`build-packages: ${file} (${(statSync(path).size / 1_048_576).toFixed(1)} MB)`);
    if (row.kind === "AppImage") continue; // it runs its own runtime to list itself; the app checks its daemon at first launch
    const format = row.kind as "deb" | "rpm";
    const listing = format === "deb" ? run(["dpkg-deb", "-c", path], outDir) : run(["rpm", "-qlvp", path], outDir);
    const scripts = format === "deb" ? run(["dpkg-deb", "-I", path, "postinst"], outDir) : run(["rpm", "-qp", "--scripts", path], outDir);
    if (listing.status !== 0 || scripts.status !== 0) { problems.push(`${format} (${arch}, ${row.app}): could not open it: ${listing.stdout.slice(0, 300)}${scripts.stdout.slice(0, 300)}`); continue; }
    problems.push(...checkPackage(format, listing.stdout, scripts.stdout, row.app, arch).map((p) => `${p} (${arch}, ${row.app})`));
    const [recommends, requires] = (format === "deb" ? [["dpkg-deb", "-f", path, "Recommends"], ["dpkg-deb", "-f", path, "Depends"]] : [["rpm", "-qp", "--recommends", path], ["rpm", "-qp", "--requires", path]]).map((cmd) => run(cmd, outDir));
    if (recommends!.status !== 0 || requires!.status !== 0) problems.push(`${format} (${arch}, ${row.app}): its relations can't be read: ${recommends!.stdout.slice(0, 300)}${requires!.stdout.slice(0, 300)}`);
    else problems.push(...checkRecommended(format, recommends!.stdout, requires!.stdout).map((p) => `${p} (${arch}, ${row.app})`));
    console.log(`build-packages: ${format} (${arch}, ${row.app}) recommends ${recommends!.stdout.trim().split(/\s*[,\n]\s*/).join(", ")}`);
    if (arch === "x64") {
      const held = parseListing(format, listing.stdout).filter((e) => e.path.startsWith(`/opt/${LINUX_PACKAGES[row.app].product}/resources/daemon/moss-screen`));
      for (const e of held) console.log(`build-packages: ${format} (${arch}, ${row.app}): ${e.path} ${e.mode} ${e.owner}/${e.group}`);
    }
  }
  return problems;
}

/** The files of an unpacked app (what the AppImage is made from) that are system libraries the package never carries. */
const unpackedLibraryProblems = (unpacked: string): string[] => walkTree(unpacked).filter((e) => SYSTEM_LIBRARY.test(e.rel.split("/").at(-1)!)).map((e) => `${join(unpacked, e.rel)} is a library the system provides (libopenh264, libva): a package never carries it`);
const unpackedFs = { exists: existsSync, modeOf: (p: string): number => statSync(p).mode };

export async function main(argv: readonly string[], root: string): Promise<number> {
  let args: BuildPackagesArgs;
  // `--require-keyring` (the release workflow's): refuse to build packages for a release while the repositories' public key is not
  // committed (scripts/release/linux-repo.ts `keyringProblem`). Without it the build only says so.
  const requireKeyring = argv.includes("--require-keyring");
  try {
    args = parseBuildPackagesArgs(argv.filter((a) => a !== "--require-keyring"), process.arch);
  } catch (err) {
    console.error(`build-packages: ${(err as Error).message}`);
    return 2;
  }
  const keyring = keyringProblem(root);
  if (keyring !== undefined) {
    if (requireKeyring) { console.error(`build-packages: ${keyring}`); return 1; }
    console.log(`build-packages: NOTE: ${keyring}`);
  }
  if (process.platform !== "linux" && !args.dryRun) {
    console.error("build-packages: the Linux packages build on Linux (fpm and rpmbuild); use --dry-run elsewhere");
    return 2;
  }
  const desktop = join(root, "apps", "desktop");
  const staged = join(desktop, "out", "daemon");
  const outDir = join(desktop, "out", "dist");
  // MOSS's own electron-builder output; its files are moved into `outDir` (its update files under MOSS's names).
  const mossDir = join(root, "apps", "moss");
  const mossOut = join(mossDir, "out", "dist");
  const stagedPlugins = join(desktop, STAGED_PLUGINS);
  const stagedModel = join(desktop, "out", STAGED_LOCAL_MODEL);
  const stagedLicences = join(desktop, "out", LICENSES_DIR);
  let carriesModel = false;
  const manifestFile = join(desktop, "out", BUNDLED_MANIFEST_FILE);
  // `stage`: this architecture's daemon and sidecar go where electron-builder.yml's extraResources reads them, just
  // before packaging.
  // `plugins`: this architecture's bundled plugins, built and measured into the manifest its daemon carries.
  const steps: Array<{ say: string; cmd: string[]; cwd: string; stage?: LinuxArch; plugins?: LinuxArch; moss?: LinuxArch }> = [
    { say: "the app", cmd: ["bun", "scripts/build.ts", "--release"], cwd: desktop },
    { say: "MOSS", cmd: ["bun", "scripts/build.ts", "--release"], cwd: mossDir },
    { say: "the link sidecar, moss-link", cmd: [...LINK_BUILD], cwd: root },
    { say: "the cross-computer mount launcher, moss-mount", cmd: [...MOUNT_BUILD], cwd: root },
    // The X11 screen helper, x64 only (arm64 follows its own rows): built on this x64 machine under the same path scrub.
    ...(args.arches.includes("x64") ? [{ say: "the screen helper, moss-screen (X11, x64)", cmd: [...SCREEN_LINUX_BUILD], cwd: root }] : []),
  ];
  for (const arch of args.arches) {
    steps.push({ say: `the bundled plugins for linux-${arch}, built (lane B's buildPluginForShipping) and measured`, cmd: [], cwd: root, plugins: arch });
    steps.push({ say: `the daemon for linux-${arch}`, cmd: ["bun", "scripts/build-daemon.ts", "--target", daemonTargetFor(arch), "--plugins-manifest", manifestFile], cwd: root });
    steps.push({ say: `${args.formats.join(", ")} for ${arch}`, cmd: ["bunx", ...electronBuilderArgs(arch, args.formats, args.channel)], cwd: desktop, stage: arch });
    // MOSS from the very same stage (apps/moss/electron-builder.yml packs apps/desktop/out/daemon and out/plugins), with MOSS Code's
    // unpacked app just made as the host it carries (MOSS_HOST_TREE_FROM, apps/moss/scripts/host-helper.mjs).
    steps.push({ say: `MOSS's ${args.formats.join(", ")} for ${arch}`, cmd: ["bunx", ...electronBuilderArgs(arch, args.formats, args.channel, "moss")], cwd: mossDir, moss: arch });
  }
  if (args.dryRun) {
    console.log(`build-packages: the bundled plugins: plugins/ at HEAD built per architecture into apps/desktop/${STAGED_PLUGINS.split("\\").join("/")}, measured into out/${BUNDLED_MANIFEST_FILE}`);
    for (const s of steps.filter((x) => x.plugins === undefined)) console.log(`build-packages: ${s.say}: (in ${s.cwd === root ? "." : s.cwd === mossDir ? "apps/moss" : "apps/desktop"}) ${s.cmd.join(" ")}`);
    return 0;
  }
  // A release is of one commit, from a fully clean checkout of it (the build reads the whole tree).
  let commit: string;
  try {
    commit = checkoutCommit(root);
  } catch (err) {
    console.error(`build-packages: ${(err as Error).message}`);
    return 1;
  }
  rmSync(outDir, { recursive: true, force: true });
  rmSync(mossOut, { recursive: true, force: true });
  // The sidecar's build carries no path of this machine's (linkBuildEnv).
  process.env.CARGO_ENCODED_RUSTFLAGS = linkBuildEnv(process.env, root).CARGO_ENCODED_RUSTFLAGS;
  delete process.env.RUSTFLAGS;
  // The level and the processors a deb is packed with (the file there says why fpm can't be told).
  process.env.PATH = `${join(root, "packaging", "linux", "zstd-for-deb")}:${process.env.PATH}`;
  const version = (JSON.parse(readFileSync(join(desktop, "package.json"), "utf8")) as { version: string }).version;
  // The bundled plugins: built per architecture from the committed files only, where electron-builder.yml packs them,
  // and measured into the manifest that architecture's daemon carries; the stages removed however the build ends (a
  // stale stage would go into a later plain `bun run dist`).
  let manifest: BundledManifest | undefined;
  try {
    for (const s of steps) {
      console.log(`build-packages: ${s.say}…`);
      if (s.plugins !== undefined) {
        const built = await buildBundledPlugins(root, stagedPlugins, daemonTargetFor(s.plugins), { stage: { allowCiArtifacts: args.allowCiArtifacts === true } });
        manifest = writeStagedManifest(stagedPlugins, manifestFile);
        console.log(`build-packages: the bundled plugins for linux-${s.plugins}: ${built.files.length} files built (${built.natives.length} native addon files), ${Object.keys(manifest.files).length} measured`);
        continue;
      }
      if (s.stage !== undefined) {
        rmSync(staged, { recursive: true, force: true });
        mkdirSync(staged, { recursive: true });
        copyFileSync(join(root, ...daemonOutput(daemonTargetFor(s.stage)).split("/")), join(staged, "moss-core"));
        copyFileSync(join(root, ...LINK_OUTPUT.split("/")), join(staged, "moss-link"));
        chmodSync(join(staged, "moss-link"), 0o755);
        copyFileSync(join(root, ...MOUNT_OUTPUT.split("/")), join(staged, "moss-mount"));
        chmodSync(join(staged, "moss-mount"), 0o755);
        // The screen helper and its notices, beside the daemon (x64): a package build never goes on without them.
        for (const f of stagedScreenFiles(s.stage)) {
          copyFileSync(join(root, ...f.from.split("/")), join(staged, f.to));
          chmodSync(join(staged, f.to), f.mode);
          console.log(`build-packages: ${f.to} staged beside moss-core (${f.mode.toString(8)}) from ${f.from}`);
        }
        // Plain Bun for plugins, beside the core (scripts/bundled-binaries.ts); the package gate before packaging.
        const target = daemonTargetFor(s.stage);
        // The model MOSS runs itself, a resources folder of its own in both apps (scripts/local-model.ts).
        rmSync(stagedModel, { recursive: true, force: true });
        carriesModel = await stageLocalModel(stagedModel, target, (line) => console.log(`build-packages: ${line}`));
        // The licences of what is in the apps, from what this build used: after the helpers' builds, which unpack their crates.
        rmSync(stagedLicences, { recursive: true, force: true });
        makeNotices(root, target, stagedLicences, { log: (line) => console.log(`build-packages: ${line}`) });
        const built = dirname(join(root, ...daemonOutput(target).split("/")));
        for (const f of bundledFiles(target)) if (existsSync(join(built, f))) { copyFileSync(join(built, f), join(staged, f)); chmodSync(join(staged, f), 0o755); }
        const core = new Uint8Array(readFileSync(join(staged, "moss-core")));
        const gate = [...bundledBinaryProblems(staged, target), ...sealProblems(core).map((p) => `the seal: ${p}`), ...packagedCoreProblems(core)];
        if (gate.length > 0) { console.error(`build-packages: the package gate: ${gate.join("; ")}`); return 1; }
      }
      if (s.moss !== undefined) process.env.MOSS_HOST_TREE_FROM = join(outDir, unpackedDir(s.moss));
      const status = runScriptLine(s.cmd.map((c) => (/[\s"']/.test(c) ? JSON.stringify(c) : c)).join(" "), s.cwd);
      delete process.env.MOSS_HOST_TREE_FROM;
      if (status !== 0) { console.error(`build-packages: ${s.say} failed (exit ${status})`); return 1; }
      if (s.moss !== undefined) {
        // MOSS's packages beside MOSS Code's, its update files under MOSS's names, and the one release held in both: the same
        // engine and bundled tree, MOSS carrying MOSS Code's app as the host.
        const os: ReleaseOs = s.moss === "x64" ? "linux-x64" : "linux-arm64";
        const moved = moveMossOutputs(mossOut, outDir, os);
        console.log(`build-packages: MOSS's ${moved.join(", ")} into ${outDir}`);
        const codeResources = join(outDir, unpackedDir(s.moss), "resources");
        const mossResources = join(mossOut, unpackedDir(s.moss), "resources");
        const problems = [
          ...(carriesModel ? localModelProblems(join(mossResources, STAGED_LOCAL_MODEL), daemonTargetFor(s.moss)) : []),
          ...licencesProblems(mossResources, daemonTargetFor(s.moss)),
          ...unpackedScreenProblems(mossResources, s.moss, unpackedFs),
          ...unpackedLibraryProblems(dirname(mossResources)),
          ...bundledPluginsProblems(mossResources, manifest!, existsSync, walkTree),
          ...samePayloadProblems({ codeResources, mossResources }),
          ...hostTreeProblems({ os, codeResources, mossResources }),
        ];
        for (const p of problems) console.error(`build-packages: ${p} (${s.moss})`);
        if (problems.length > 0) return 1;
        console.log("build-packages: MOSS Code and MOSS carry the same engine and tree, and MOSS carries the host");
        continue;
      }
      if (s.stage !== undefined) {
        // What electron-builder packed (its unpacked app) is exactly the tree the daemon's manifest names.
        const resources = join(outDir, s.stage === "x64" ? "linux-unpacked" : `linux-${s.stage}-unpacked`, "resources");
        const problems = [...(carriesModel ? localModelProblems(join(resources, STAGED_LOCAL_MODEL), daemonTargetFor(s.stage)) : []), ...licencesProblems(resources, daemonTargetFor(s.stage)), ...unpackedScreenProblems(resources, s.stage, unpackedFs), ...unpackedLibraryProblems(dirname(resources)), ...bundledPluginsProblems(resources, manifest!, existsSync, walkTree)];
        for (const f of stagedScreenFiles(s.stage)) if (existsSync(join(resources, "daemon", f.to))) console.log(`build-packages: ${f.to} in the unpacked app (what the AppImage and the packages are made from): ${(statSync(join(resources, "daemon", f.to)).mode & 0o777).toString(8)}`);
        for (const p of problems) console.error(`build-packages: ${p} (${s.stage})`);
        if (problems.length > 0) return 1;
        // The same tree for a server on this architecture: the tarball and its update files.
        writePluginsAssets(outDir, version, s.stage === "x64" ? "linux-x64" : "linux-arm64", args.channel, join(resources, "plugins"));
      }
    }
  } catch (err) {
    console.error(`build-packages: ${(err as Error).message}`);
    return 1;
  } finally {
    rmSync(staged, { recursive: true, force: true });
    rmSync(stagedPlugins, { recursive: true, force: true });
    rmSync(stagedModel, { recursive: true, force: true });
    rmSync(stagedLicences, { recursive: true, force: true });
    rmSync(manifestFile, { force: true });
  }
  // The daemon for a server's own update: each architecture's binary as its release file, with its update files.
  for (const a of args.arches) writeCoreAssets(outDir, version, a === "x64" ? "linux-x64" : "linux-arm64", args.channel, join(root, ...daemonOutput(daemonTargetFor(a)).split("/")));
  // Plain Bun for plugins, for a server install on this architecture (scripts/bundled-binaries.ts).
  for (const a of args.arches) writePluginBunAssets(outDir, a === "x64" ? "linux-x64" : "linux-arm64", args.channel, join(dirname(join(root, ...daemonOutput(daemonTargetFor(a)).split("/"))), "moss-plugin-bun"));
  // A full release serves beta users too: its update files under the beta names.
  writeServedCopies(outDir, args.channel, args.arches.map((a) => (a === "x64" ? "linux-x64" : "linux-arm64")));
  for (const a of args.arches) mossServedCopies(outDir, args.channel, a === "x64" ? "linux-x64" : "linux-arm64", copyFileSync);
  // The commit these packages are of, for the owner's release step (scripts/release/publish.ts).
  for (const a of args.arches) writeBuildCommit(outDir, a === "x64" ? "linux-x64" : "linux-arm64", commit);
  // Everything this build left against the artifact table (scripts/release/artifacts.ts), both ways: a file built that the table
  // doesn't name, and a file of the table that was not built. Only for a full build (every format: the update files come with them).
  if (LINUX_FORMATS.every((f) => args.formats.includes(f))) {
    const tableProblems = builtArtifactProblems(version, args.arches.map((a) => (a === "x64" ? "linux-x64" : "linux-arm64") as ReleaseOs), args.channel, readdirSync(outDir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name));
    for (const p of tableProblems) console.error(`build-packages: ${p}`);
    if (tableProblems.length > 0) return 1;
    console.log("build-packages: every file of the artifact table is built, and nothing else");
  }
  // The identity scan over everything built (scripts/release/name-scan.ts): skipped, and said, without the guard.
  try {
    const scan = runNameScan(outDir, { required: false });
    console.log(scan.ran ? `build-packages: identity scan: ${scan.scanned}/${scan.total} files, no hit` : `build-packages: identity scan skipped (${scan.reason})`);
  } catch (err) {
    console.error(`build-packages: ${(err as Error).message}`);
    return 1;
  }
  if (args.check) {
    const problems = args.arches.flatMap((arch) => checkBuilt(outDir, arch, args.formats));
    for (const p of problems) console.error(`build-packages: ${p}`);
    if (problems.length > 0) return 1;
    console.log("build-packages: every package holds the daemon, the link sidecar, the AppArmor profile and packaging/linux's scripts");
  }
  return 0;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2), join(dirname(fileURLToPath(import.meta.url)), "..")));
