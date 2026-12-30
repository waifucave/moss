// MOSS carries the background host too (spec §3.1: each app carries the engine and the host; R7: the host has ONE fixed
// identity, the same in both apps; lane PK). electron-builder's `afterPack` (electron-builder.yml): after MOSS.app is laid
// out and before its fuses are flipped and it is signed, it puts the host helper MOSS Code's build just made into
// `MOSS.app/Contents/Frameworks/MOSS Host.app`, so MOSS's own signing seals it with MOSS.
//
// The helper is MOSS Code's, byte for byte (its app.asar is MOSS Code's main process, which is the host when it runs from the
// helper: apps/desktop/src/main/host-program.ts), never one made from MOSS's own app.asar, which has no host in it. So it is
// made once, by MOSS Code's afterPack (apps/desktop/scripts/host-helper.mjs), and copied from the stash the release build
// names (`MOSS_HOST_HELPER_STASH`), which also refuses a MOSS without it (scripts/release/build.ts). A plain `bun run dist`
// names none: MOSS is packaged without a host, and says so.
import { verifyAppleIcon } from "../../../scripts/verify-apple-icon.mjs";
import { oneTime } from "../../../packaging/linux/one-time.mjs";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, cpSync, existsSync, linkSync, lstatSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

export const HOST_HELPER_STASH_ENV = "MOSS_HOST_HELPER_STASH";

/** The helper's name MOSS's profile carries (the engine's `hostProductName`): `.dev` ids carry the dev host. */
export function hostHelperName(appId) {
  return appId.endsWith(".dev") ? "MOSS Host Dev.app" : "MOSS Host.app";
}

/** Copies the stashed helper into the laid-out app; returns its path, or undefined when the stash holds none for this profile. */
export function carryHostHelper({ appPath, appId, stash }) {
  const name = hostHelperName(appId);
  const from = join(stash, name);
  if (!existsSync(join(from, "Contents", "Info.plist"))) return undefined;
  const to = join(appPath, "Contents", "Frameworks", name);
  rmSync(to, { recursive: true, force: true });
  cpSync(from, to, { recursive: true, verbatimSymlinks: true });
  return to;
}

/** Windows and Linux (the release wave, lane RP): the host is MOSS Code's program, started as `<its executable> --moss-program=host`
 *  (apps/desktop/src/main/host-program.ts), and MOSS's app.asar has no host in it. So MOSS carries MOSS Code's whole unpacked app in
 *  `resources/host/`, its executable renamed `moss-host[.exe]`, from the folder the release build names (`MOSS_HOST_TREE_FROM`:
 *  MOSS Code's `win-unpacked` or `linux-unpacked`). The engine and the bundled tree are MOSS's own beside it, never copied twice
 *  (scripts/release/two-apps.ts's `hostTreeProblems` holds the result to MOSS Code's app.asar). */
export const HOST_TREE_FROM_ENV = "MOSS_HOST_TREE_FROM";
export const HOST_TREE_DIR = "host";
/** MOSS Code's executable in its unpacked app, by platform. */
export const CODE_EXECUTABLE = { linux: "moss-code", win32: "MOSS Code.exe" };
const NOT_COPIED = new Set(["resources/daemon", "resources/plugins", "resources/local-model", "resources/apparmor-profile"]);

/** Copies the unpacked MOSS Code in `from` to `<resourcesDir>/host`; returns the host's executable path, or undefined when `from` holds no MOSS Code. */
export function carryHostTree({ resourcesDir, from, platform }) {
  const code = CODE_EXECUTABLE[platform];
  if (code === undefined || !existsSync(join(from, code))) return undefined;
  const to = join(resourcesDir, HOST_TREE_DIR);
  rmSync(to, { recursive: true, force: true });
  cpSync(from, to, {
    recursive: true,
    verbatimSymlinks: true,
    filter: (src) => !NOT_COPIED.has(relative(from, src).split("\\").join("/")),
  });
  const exe = join(to, platform === "win32" ? "moss-host.exe" : "moss-host");
  renameSync(join(to, code), exe);
  if (platform !== "win32") chmodSync(exe, 0o755);
  return exe;
}

/** The smallest file worth keeping once. */
const LINK_FROM_BYTES = 1024 * 1024;
/** Each copy gets its own rights when a package is installed (packaging/linux/after-install.sh), so each stays a file of its own. */
const NEVER_LINKED = new Set(["chrome-sandbox"]);

/** Linux: Electron's large files are the same in MOSS and in the host it carries. The host's become hard links to MOSS's own, which a deb and
 *  an rpm keep, so each is downloaded and stored once. A hard link, never a symbolic one: a program finds its folder by the path it was
 *  started from, and the host's is `resources/host`. Only equal files with equal rights are linked. Returns what was linked. */
export function linkHostFiles({ appOutDir, executable }) {
  const host = join(appOutDir, "resources", HOST_TREE_DIR);
  if (!existsSync(host)) return [];
  const digest = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
  const linked = [];
  for (const folder of [".", "locales"]) {
    if (!existsSync(join(host, folder))) continue;
    for (const name of readdirSync(join(host, folder))) {
      if (NEVER_LINKED.has(name)) continue;
      const copy = join(host, folder, name);
      const own = join(appOutDir, folder, name === "moss-host" ? executable : name);
      if (!existsSync(own)) continue;
      const [a, b] = [lstatSync(copy), lstatSync(own)];
      if (!a.isFile() || !b.isFile() || a.size < LINK_FROM_BYTES || a.size !== b.size || a.mode !== b.mode || a.ino === b.ino) continue;
      if (digest(copy) !== digest(own)) continue;
      const made = `${copy}.link`;
      linkSync(own, made);
      renameSync(made, copy);
      linked.push({ path: relative(appOutDir, copy), bytes: a.size });
    }
  }
  return linked;
}

/** The Linux apps laid out and not linked yet. */
const laidOut = new Map();

// Windows ships one x64 NSIS target. Its 7z archive does not preserve hard links.
// Compare the finished files after signing, and compile the copies into the installer.
// Leave the two programs, their resources and anything that differs alone.
let windows;
export function packWindowsHost(appOutDir, include) {
  const host = join(appOutDir, "resources", HOST_TREE_DIR);
  const copies = [];
  let bytes = 0;
  for (const folder of ["", "locales"]) {
    if (!existsSync(join(host, folder))) continue;
    for (const name of readdirSync(join(host, folder)).sort()) {
      if (!/^[\w.-]+\.(?:dll|pak|bin|dat|json|html|txt)$/i.test(name)) continue;
      const path = join(folder, name), own = join(appOutDir, path), copy = join(host, path);
      if (!existsSync(own)) continue;
      const a = lstatSync(own), b = lstatSync(copy);
      if (!a.isFile() || !b.isFile() || a.size !== b.size || !readFileSync(own).equals(readFileSync(copy))) continue;
      copies.push(path);
      bytes += a.size;
    }
  }
  const lines = copies.map(p => `!insertmacro mossHostCopy "${p.replaceAll("/", "\\")}"`);
  if (copies.length) lines.unshift('CreateDirectory "$INSTDIR\\resources\\host\\locales"');
  // electron-builder measures win-unpacked while the copies are absent.
  lines.unshift(`!define MOSS_HOST_COPY_KB ${Math.round(bytes / 1024)}`);
  writeFileSync(include, lines.join("\n") + "\n");
  for (const path of copies) rmSync(join(host, path));
  console.log(`  • Windows host files packed once  ${copies.length} files, ${bytes} bytes before compression`);
  // Keep win-unpacked usable on its own and for the checks after packaging.
  return () => {
    for (const path of copies) copyFileSync(join(appOutDir, path), join(host, path));
    rmSync(include);
  };
}

/** electron-builder's `artifactBuildStarted`: the fuses are set by then (they are part of the program, so the two are equal only after
 *  that), and nothing is packed before the first of these. */
export async function artifactBuildStarted(event) {
  if (windows && event.targetPresentableName === "nsis") {
    windows.installer = event.file;
    windows.restore = packWindowsHost(windows.appOutDir, windows.include);
  }
  for (const [appOutDir, executable] of laidOut) {
    laidOut.delete(appOutDir);
    const linked = linkHostFiles({ appOutDir, executable });
    console.log(`  • host files kept once  ${linked.length} files, ${(linked.reduce((n, f) => n + f.bytes, 0) / 1e6).toFixed(1)} MB on disk`);
  }
}

export async function artifactBuildCompleted(event) {
  if (windows?.restore && windows.installer === event.file) {
    windows.restore();
    windows = undefined;
  }
}

/** electron-builder's `afterPack`. */
export default async function afterPack(context) {
  if (context.electronPlatformName === "linux" || context.electronPlatformName === "win32") {
    if (context.electronPlatformName === "win32") {
      windows = { appOutDir: context.appOutDir, include: join(context.packager.projectDir, "out", "host-copies.nsh") };
      rmSync(windows.include, { force: true });
    }
    const from = process.env[HOST_TREE_FROM_ENV];
    if (!from) {
      console.log("  • no host for MOSS (a plain dist: the release build names MOSS Code's unpacked app)");
      return;
    }
    const exe = carryHostTree({ resourcesDir: join(context.appOutDir, "resources"), from, platform: context.electronPlatformName });
    if (exe === undefined) throw new Error(`MOSS's build was given ${HOST_TREE_FROM_ENV} (${from}) but it holds no MOSS Code to carry as the host`);
    console.log(`  • host (MOSS Code's app)  ${exe}`);
    if (context.electronPlatformName === "linux") {
      // After the host is carried in: one time on every file, the same as MOSS Code's (packaging/linux/one-time.mjs).
      oneTime(context.appOutDir);
      laidOut.set(context.appOutDir, context.packager.executableName);
    }
    return;
  }
  if (context.electronPlatformName !== "darwin" && context.electronPlatformName !== "mas") return;
  const packager = context.packager;
  const appPath = join(context.appOutDir, `${packager.appInfo.productFilename}.app`);
  if (packager.config?.mac?.icon?.endsWith(".icon")) verifyAppleIcon(appPath);
  const stash = process.env[HOST_HELPER_STASH_ENV];
  if (!stash) {
    console.log("  • no host helper for MOSS (a plain dist: the release build stages MOSS Code's)");
    return;
  }
  const host = carryHostHelper({ appPath, appId: packager.appInfo.id, stash });
  if (host === undefined) throw new Error(`MOSS's build was given ${HOST_HELPER_STASH_ENV} but it holds no ${hostHelperName(packager.appInfo.id)} (found: ${existsSync(stash) ? readdirSync(stash).join(", ") || "nothing" : "no folder"})`);
  console.log(`  • host helper (MOSS Code's)  ${host}`);
}
