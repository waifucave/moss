// MOSS's packages (plan §4 M1): the installers' hooks against packaging/installer-hooks.ts, electron-builder.yml's
// Linux packages and Windows installer against packaging/, winget's manifests, the Homebrew cask, and
// build-packages.ts's pure parts. The packages themselves are built and opened by CI's packages job.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, symlinkSync, rmSync, statSync, writeFileSync, renameSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { giveBackCommand, UNINSTALL_EXIT } from "../packages/core/src/fence/win-uninstall";
import { AUTOSTART_SUBCOMMAND, INSTALLER_HOOKS, LAUNCHD_LABEL, autostartArgs } from "../packaging/installer-hooks";
import { BWRAP_ATTACH } from "../packages/core/src/fence/linux-userns-hint";
import { oneTime, packageTime } from "../packaging/linux/one-time.mjs";
import { linkBinaryName } from "../packages/core/src/links/sidecar-binary";
import { AFTER_INSTALL_MARK, checkPackage, checkRecommended, COMPUTER_USE_PACKAGES, electronBuilderArgs, executablesOf, goProblem, LINK_BUILD, LINK_OUTPUT, MOUNT_BUILD, MOUNT_MAC_BUILD, MOUNT_OUTPUT, mountMacEnv, packageArchNames, packagedCoreProblems, parseBuildPackagesArgs, parseListing, REQUIRED_FILES, requiredFiles } from "./build-packages";
import * as buildPackages from "./build-packages";
import { screenBinaryName } from "../packages/core/src/screen/binary";
import { caskFrom } from "./release-lib";
import { windowsInstallFolder } from "./release/install-check";
import { LICENSES_DIR, NOTICES_FILE } from "./release/desktop-notices";
import { BUNDLED_PLUGIN_IDS, BUNDLED_PLUGINS_DIR, STAGED_PLUGINS } from "./release/bundled-plugins";
import { renderWinget, wingetInstallerUrl } from "./winget";
import { TEST_BUILD_LABEL, TEST_BUILD_SENTINEL } from "./test-build";

const ROOT = join(import.meta.dir, "..");
const DESKTOP = join(ROOT, "apps", "desktop");
const read = (rel: string): string => readFileSync(join(ROOT, rel), "utf8");
const builder = Bun.YAML.parse(read("apps/desktop/electron-builder.yml")) as Record<string, any>;

/** The lines a file runs, its comments dropped (`#` for shell and Ruby, `;` for NSIS). */
function codeLines(text: string, comment: string): string[] {
  return text.split("\n").map((l) => l.trim()).filter((l) => l !== "" && !l.startsWith(comment));
}

/** electron-builder's Linux script macros, as FpmTarget fills them. */
const MACROS: Record<string, string> = { executable: "moss-code", sanitizedProductName: "moss-code", productFilename: "moss-code" };
function renderLinux(rel: string): string {
  return read(rel).replace(/\$\{([a-zA-Z]+)\}/g, (_, name: string) => {
    if (!(name in MACROS)) throw new Error(`${rel}: electron-builder knows no macro ${name}`);
    return MACROS[name]!;
  });
}

/** One part of a rendered Linux script: from the line that starts with `from` up to (not with) the line that starts with `to`, or the end. */
function readLinux(rel: string, from: string, to: string | undefined): string {
  const lines = renderLinux(rel).split("\n");
  const a = lines.findIndex((l) => l.startsWith(from));
  if (a < 0) throw new Error(`${rel}: no line starts with ${from}`);
  const b = to === undefined ? lines.length : lines.findIndex((l, i) => i > a && l.startsWith(to));
  if (b < 0) throw new Error(`${rel}: no line starts with ${to}`);
  return lines.slice(a, b).join("\n");
}

/** The shell text of a cask's `script:` args: the single-quoted pieces after `"-c",`, joined as Ruby joins adjacent literals. */
function shellScript(code: string): string | undefined {
  const at = code.indexOf('"-c",');
  if (at < 0) return undefined;
  const pieces: string[] = [];
  for (const line of code.slice(at + '"-c",'.length).split("\n").map((l) => l.trim()).filter((l) => l !== "")) {
    const m = /^'(.*)'(?: \\|,)$/.exec(line);
    if (m === null) break;
    pieces.push(m[1]!);
  }
  return pieces.join("");
}

/** The arguments after the script (`"sh"`, the engine, the other app's two places), as the cask lists them. */
function shellArgs(code: string): string[] {
  const at = code.indexOf('"sh",');
  return [...code.slice(at, code.indexOf("]", at)).matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
}

/** The script a cask's `uninstall script:` runs through /bin/sh, run here against fake engines in a throwaway HOME and
 *  throwaway app folders (the candidate paths are the cask's own arguments, rebuilt under the temp dir). `other` is the other app's name. */
function caskGuardRows(code: string, other: string): void {
  const script = shellScript(code);
  expect(script).toBeDefined();
  const root = mkdtempSync(join(tmpdir(), "moss-cask-guard-"));
  const run = (where: "appdir" | "applications" | "home" | "none", binary = true): { status: number | null; stdout: string } => {
    const base = mkdtempSync(join(root, "case-"));
    const appdir = join(base, "appdir"), applications = join(base, "Applications"), home = join(base, "home");
    mkdirSync(appdir, { recursive: true }); mkdirSync(applications, { recursive: true }); mkdirSync(join(home, "Applications"), { recursive: true });
    const engine = join(base, "moss-core");
    if (binary) writeFileSync(engine, `#!/bin/sh\necho "ran: $*"\n`, { mode: 0o755 });
    const dirs = { appdir: join(appdir, `${other}.app`), applications: join(applications, `${other}.app`), home: join(home, "Applications", `${other}.app`) };
    if (where !== "none") mkdirSync(dirs[where]);
    const r = spawnSync("/bin/sh", ["-c", script!, "sh", engine, dirs.appdir, dirs.applications], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: home } });
    return { status: r.status, stdout: r.stdout };
  };
  // The other app is in the app folder, /Applications or ~/Applications: nothing is removed.
  for (const where of ["appdir", "applications", "home"] as const) expect(run(where), where).toEqual({ status: 0, stdout: "" });
  // No other app anywhere: login start goes, through the daemon's own command.
  expect(run("none")).toEqual({ status: 0, stdout: "ran: autostart remove\n" });
  // The app's own binary is gone: exit 0 and nothing runs.
  expect(run("none", false)).toEqual({ status: 0, stdout: "" });
}

describe("the installers' hooks", () => {
  test("the one command they call is lane C's login start, and an uninstall removes it (stopping the daemon)", () => {
    expect(autostartArgs("remove")).toEqual([AUTOSTART_SUBCOMMAND, "remove"]);
    expect(AUTOSTART_SUBCOMMAND).toBe("autostart");
    // `disable` would keep the definitions and leave the daemon running, its files locked on Windows.
    for (const [installer, hook] of Object.entries(INSTALLER_HOOKS)) if (hook.onUninstall !== null) expect(hook.onUninstall, installer).toBe("remove");
  });

  test("no installer turns login start on (the app does, at its first launch), and every hook file exists", () => {
    for (const [installer, hook] of Object.entries(INSTALLER_HOOKS)) {
      expect(hook.onInstall, installer).toBeNull();
      if (hook.file !== null) expect(existsSync(join(ROOT, hook.file)), hook.file).toBe(true);
    }
  });

  test("the Homebrew cask's uninstall removes it through the daemon, as the user, only when MOSS is not installed, and goes on without the app", () => {
    const code = codeLines(read("packaging/moss-code.rb.tmpl"), "#").join("\n");
    // Through /bin/sh, so a binary already gone (the app in the Trash) exits 0: Homebrew refuses a missing executable.
    expect(code).toContain('executable:   "/bin/sh"');
    // The wrapped lines join to the same shell text as before (Ruby joins adjacent string literals).
    expect(shellScript(code)).toBe(`[ -x "$1" ] || exit 0; for d in "$2" "$3" "$HOME/Applications/MOSS.app"; do [ -d "$d" ] && exit 0; done; exec "$1" ${autostartArgs("remove").join(" ")}`);
    expect(shellArgs(code)).toEqual(["sh", "#{appdir}/MOSS Code.app/Contents/Resources/daemon/moss-core", "#{appdir}/MOSS.app", "/Applications/MOSS.app"]);
    expect(code).toContain("sudo:         false");
    // Homebrew fails an uninstall whose script fails unless told otherwise; the app may already be gone.
    expect(code).toContain("must_succeed: false");
    // No launchctl stanza: it would remove the login item MOSS shares.
    expect(code).not.toContain("launchctl");
    expect(code).toContain('uninstall quit:   "com.waifucave.moss.code"');
    if (process.platform !== "win32") caskGuardRows(code, "MOSS");
  });

  test("the cask's zap takes the caches, the preferences and the logs, and the login item only through the shared guard", () => {
    const code = codeLines(read("packaging/moss-code.rb.tmpl"), "#").join("\n");
    const zapAt = code.indexOf("zap script: {"), trashAt = code.indexOf("trash:  [", zapAt);
    expect(zapAt).toBeGreaterThan(code.indexOf("uninstall quit:"));
    expect(shellScript(code.slice(zapAt, trashAt))).toBe(`for b in "$1" "$HOME/.moss/bin/daemon/moss-core"; do [ -x "$b" ] && { for d in "$2" "$3" "$HOME/Applications/MOSS.app"; do [ -d "$d" ] && exit 0; done; exec "$b" ${autostartArgs("remove").join(" ")}; }; done; exit 0`);
    const zap = code.slice(trashAt, code.indexOf("]", trashAt));
    const paths = [...zap.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(paths).toEqual(["~/Library/Caches/@waifucavemoss-desktop-updater", "~/Library/Caches/com.waifucave.moss.code", "~/Library/Caches/com.waifucave.moss.code.ShipIt",
      "~/Library/Logs/MOSS Code", "~/Library/Preferences/com.waifucave.moss.code.plist"]);
  });

  test("zap with the app already removed uses the home copy, and leaves login start while MOSS is installed", () => {
    if (process.platform === "win32") return;
    const code = codeLines(read("packaging/moss-code.rb.tmpl"), "#").join("\n");
    const zapAt = code.indexOf("zap script: {");
    const script = shellScript(code.slice(zapAt));
    expect(script).toBeDefined();
    const run = (otherIn: "none" | "applications" | "home") => {
      const base = mkdtempSync(join(tmpdir(), "moss-zap-guard-"));
      const home = join(base, "home"), applications = join(base, "Applications");
      mkdirSync(join(home, ".moss", "bin", "daemon"), { recursive: true }); mkdirSync(join(home, "Applications"), { recursive: true }); mkdirSync(applications);
      writeFileSync(join(home, ".moss", "bin", "daemon", "moss-core"), `#!/bin/sh\necho "ran: $*"\n`, { mode: 0o755 });
      if (otherIn === "applications") mkdirSync(join(applications, "MOSS.app"));
      if (otherIn === "home") mkdirSync(join(home, "Applications", "MOSS.app"));
      // $1 (the app's engine) is gone, as after the uninstall.
      const r = spawnSync("/bin/sh", ["-c", script!, "sh", join(base, "gone", "moss-core"), join(base, "appdir", "MOSS.app"), join(applications, "MOSS.app")], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: home } });
      return { status: r.status, stdout: r.stdout };
    };
    expect(run("none")).toEqual({ status: 0, stdout: "ran: autostart remove\n" });
    expect(run("applications")).toEqual({ status: 0, stdout: "" });
    expect(run("home")).toEqual({ status: 0, stdout: "" });
  });

  test("the Windows installer and uninstaller stop the engine through the daemon before electron-builder's running-app check, without a console window", () => {
    const code = codeLines(read("packaging/windows/installer.nsh"), ";");
    // The hook runs before the check that ends what runs from the install folder, and keeps that check.
    expect(code).toContain("!macro customCheckAppRunning");
    expect(code.slice(-3)).toEqual(["!insertmacro IS_POWERSHELL_AVAILABLE", "!insertmacro _CHECK_APP_RUNNING", "!macroend"]);
    expect(code).toContain('!include "getProcessInfo.nsh"');
    expect(code).toContain("Var pid");
    // The home's engine (the login item's copy), else this install's own.
    expect(code).toContain('StrCpy $mossCoreSelf "$PROFILE\\.moss\\bin\\daemon\\moss-core.exe"');
    expect(code).toContain('StrCpy $mossCoreSelf "$INSTDIR\\resources\\daemon\\moss-core.exe"');
    // The last app removes login start; an upgrade (installer or --updated uninstaller) only stops the engine, login start kept.
    expect(code).toContain(`!insertmacro mossCli "$mossCoreSelf" "${autostartArgs("remove").join(" ")}" "autostart remove"`);
    expect(code).toContain("${If} ${isUpdated}");
    expect(code.filter((l) => l === '!insertmacro mossCli "$mossCoreSelf" "autostart stop" "autostart stop"')).toHaveLength(3);
    // With MOSS installed: stop, then the definitions handed to MOSS (nothing in this folder is a candidate).
    expect(code).toContain('${ElseIf} ${FileExists} "$LOCALAPPDATA\\Programs\\@waifucavemoss-moss\\MOSS.exe"');
    expect(code).toContain('!insertmacro mossCli "$mossCoreOther" `autostart refresh --leaving "$INSTDIR"` "autostart refresh --leaving"');
    // The command runs without a console window (nsExec), its exit and output in the home's log; an uninstall gives what still runs
    // from the home's engine folder a bounded time, then ends it.
    expect(code).toContain(`nsExec::ExecToStack '"\${CLI}" \${ARGS}'`);
    expect(code.filter((l) => l === "!insertmacro mossEngineGone")).toHaveLength(2);
    // What the sandbox's setup made goes with the LAST app alone: once, after the engine is gone, never at an upgrade or while MOSS stays.
    expect(code.slice(code.indexOf("${ElseIf} ${FileExists} \"$LOCALAPPDATA\\Programs\\@waifucavemoss-moss\\MOSS.exe\"")).join("\n")).toContain(
      ["${Else}", `!insertmacro mossCli "$mossCoreSelf" "${autostartArgs("remove").join(" ")}" "autostart remove"`, "!insertmacro mossEngineGone", "!insertmacro mossSandboxGone", "${EndIf}"].join("\n"));
    expect(code.filter((l) => l === "!insertmacro mossSandboxGone")).toHaveLength(1);
    expect(code.join("\n")).toContain("$$t.Elapsed.TotalSeconds -lt 20");
    expect(code).not.toContain("ExecWait");
    expect(code).not.toContain("customUnInstall");
    // ${isUpdated} (electron-builder's flag test) writes $R9: the hook's paths are its own variables, and it uses no $R register at all.
    expect(code).toContain("Var mossCoreSelf");
    expect(code).toContain("Var mossCoreOther");
    expect(code.join("\n")).not.toMatch(/\$R\d\b/);
  });

  test("each uninstaller takes the setup's own copy with it, and not while an update runs it", () => {
    for (const [nsh, app] of [["installer.nsh", "desktop"], ["installer-moss.nsh", "moss"]] as const) {
      // electron-builder names the folder after the package: its scoped name without the slash, in small letters, then "-updater".
      const folder = `${(JSON.parse(read(`apps/${app}/package.json`)) as { name: string }).name.replace("/", "").toLowerCase()}-updater`;
      const code = codeLines(read(`packaging/windows/${nsh}`), ";").join("\n");
      expect(code, nsh).toContain(["${IfNot} ${isUpdated}", `RMDir /r "$LOCALAPPDATA\\${folder}"`, "${EndIf}"].join("\n"));
    }
  });

  test("each Windows installer ends a running one-copy step before it touches a file, and starts its own without waiting", () => {
    for (const nsh of ["installer.nsh", "installer-moss.nsh"]) {
      const code = codeLines(read(`packaging/windows/${nsh}`), ";");
      const at = (line: string) => code.indexOf(line);
      expect(at('!include "${MOSS_NSH_DIR}\\one-copy.nsh"'), nsh).toBeGreaterThan(-1);
      expect(at("!insertmacro mossOneCopyEnd"), nsh).toBeGreaterThan(at("!macro customCheckAppRunning"));
      expect(at("!insertmacro mossOneCopyEnd"), nsh).toBeLessThan(at('!include "${MOSS_NSH_DIR}\\unpack-and-move.nsh"'));
      expect(code.join("\n"), nsh).toContain("!insertmacro mossOneCopyStart");
      expect(code.join("\n"), nsh).not.toContain("engine one-copy");
    }
    const step = codeLines(read("packaging/windows/one-copy.nsh"), ";").join("\n");
    expect(step).toContain("kernel32::CreateProcessW");
    expect(step).toContain("i 0x08004000");
  });

  test("none reaches launchctl, systemctl or Task Scheduler itself, and none turns it on", () => {
    for (const [rel, comment] of [["packaging/moss-code.rb.tmpl", "#"], ["packaging/windows/installer.nsh", ";"], ["packaging/linux/after-install.sh", "#"], ["packaging/linux/before-install.sh", "#"], ["packaging/linux/after-remove.sh", "#"]] as const) {
      const code = codeLines(read(rel), comment).join("\n");
      expect(code, rel).not.toMatch(/\b(launchctl|systemctl|schtasks)\b/);
      expect(code, rel).not.toContain(`${AUTOSTART_SUBCOMMAND} enable`);
    }
  });
});

describe("the Linux packages (electron-builder.yml and packaging/linux)", () => {
  test("the deb and the rpm run packaging/linux's scripts and install its AppArmor profile", () => {
    for (const format of ["deb", "rpm"]) {
      const options = builder[format] as Record<string, string>;
      expect(resolve(DESKTOP, options.afterInstall!)).toBe(join(ROOT, "packaging", "linux", "after-install.sh"));
      expect(resolve(DESKTOP, options.afterRemove!)).toBe(join(ROOT, "packaging", "linux", "after-remove.sh"));
      expect(resolve(DESKTOP, options.appArmorProfile!)).toBe(join(ROOT, "packaging", "linux", "apparmor-profile"));
    }
  });

  test("the packages name the owner's contact as their maintainer", () => {
    expect(builder.linux.maintainer).toBe("MOSS <w@waifucave.com>");
  });

  test("the deb and the rpm are named moss-code, file and package, with no folder in the name", () => {
    expect(builder.deb.packageName).toBe("moss-code");
    expect(builder.rpm.packageName).toBe("moss-code");
    expect(builder.deb.artifactName).toBe("moss-code_${version}_${arch}.${ext}");
    expect(builder.rpm.artifactName).toBe("moss-code-${version}.${arch}.${ext}");
    for (const name of [builder.deb.artifactName, builder.rpm.artifactName, builder.appImage.artifactName] as string[]) expect(name).not.toMatch(/[/@]|\$\{name\}/);
  });

  test("they depend on electron-builder's own list plus bubblewrap (the Bash tool's sandbox) and libsecret", () => {
    expect(builder.deb.depends).toEqual(["libgtk-3-0", "libnotify4", "libnss3", "libxss1", "libxtst6", "xdg-utils", "libatspi2.0-0", "libuuid1", "libsecret-1-0", "bubblewrap"]);
    expect(builder.rpm.depends).toEqual(["gtk3", "libnotify", "nss", "libXScrnSaver", "(libXtst or libXtst6)", "xdg-utils", "at-spi2-core", "(libuuid or libuuid1)", "libsecret", "bubblewrap"]);
  });

  test("the scripts and the profile use only macros electron-builder fills, and the scripts parse", () => {
    for (const rel of ["packaging/linux/after-install.sh", "packaging/linux/after-remove.sh", "packaging/linux/apparmor-profile"]) renderLinux(rel);
    if (process.platform === "win32") return;
    for (const rel of ["packaging/linux/after-install.sh", "packaging/linux/after-remove.sh"]) {
      const r = spawnSync("bash", ["-n"], { input: renderLinux(rel), encoding: "utf8" });
      expect(r.status, `${rel}: ${r.stderr}`).toBe(0);
    }
  });

  test("after-install links `moss` to the daemon's command line and loads the AppArmor profile; after-remove undoes both", () => {
    const install = renderLinux("packaging/linux/after-install.sh");
    expect(install).toContain(`CLI='${AFTER_INSTALL_MARK}'`);
    expect(install).toContain("update-alternatives --install '/usr/bin/moss' 'moss' \"$CLI\" 100");
    expect(install).toContain("APPARMOR_PROFILE_TARGET='/etc/apparmor.d/moss-code'");
    expect(install).toContain("apparmor_parser --replace");
    // The install marker beside the daemon: a package's daemon never updates itself.
    expect(install).toContain(`printf '{"kind":"package"}\\n' > "$(dirname "$CLI")/install.json"`);
    const remove = renderLinux("packaging/linux/after-remove.sh");
    expect(remove).toContain("update-alternatives --remove 'moss' \"$CLI\"");
    expect(remove).toContain('rm -f "$(dirname "$CLI")/install.json"');
    expect(remove).toContain("apparmor_parser --remove");
    // Only empty folders, and only the app's own.
    expect(remove).toContain("find '/opt/moss-code' -depth -type d -empty -delete");
  });

  test("the bot sandbox's bubblewrap gets Ubuntu's restricted AppArmor profile under our names, shared by both packages, never over another profile for bwrap", () => {
    const install = renderLinux("packaging/linux/after-install.sh");
    expect(install).toContain("APPARMOR_DIR='/etc/apparmor.d'");
    expect(install).toContain('BWRAP_PROFILE_TARGET="$APPARMOR_DIR/moss-bwrap"');
    // Only where the restriction reads 1; the effect probe reads the label inside bwrap.
    expect(install).toContain("USERNS_SYSCTL_FILE='/proc/sys/kernel/apparmor_restrict_unprivileged_userns'");
    expect(install).toContain("/proc/self/attr/apparmor/current");
    // The shape: bwrap sets its namespace up; what it starts is stacked into a child that has no capabilities. Never `unconfined`.
    expect(install).toContain("profile moss-bwrap /usr/bin/bwrap flags=(attach_disconnected,mediate_deleted) {");
    expect(install).toContain("allow pix /** -> &moss-bwrap//&moss-unpriv-bwrap,");
    expect(install).toContain("profile moss-unpriv-bwrap flags=(attach_disconnected,mediate_deleted) {");
    expect(install).toContain("audit deny capability,");
    expect(install.slice(install.indexOf("BWRAP_PROFILE'") , install.indexOf("\nBWRAP_PROFILE\n"))).not.toContain("unconfined");
    // Built in a private folder and installed whole: never a `.new` file inside /etc/apparmor.d.
    expect(install).toContain("mktemp -d /run/moss-bwrap.XXXXXX");
    expect(install).toContain('install -m 0644 "$work/moss-bwrap" "$BWRAP_PROFILE_TARGET"');
    expect(install).not.toContain('.new"');
    // A dpkg trigger runs the script again as `triggered`.
    expect(install).toContain('if [ "${1:-}" = triggered ]; then');
    const remove = renderLinux("packaging/linux/after-remove.sh");
    // Removed with the last MOSS package only.
    expect(remove).toContain("BWRAP_PROFILE_DEST='/etc/apparmor.d/moss-bwrap'");
    expect(remove).toContain("OTHER_INSTALLED=1");
  });

  test("the docs' security page carries the same profile text, to save by hand, and the disclosure sentence", () => {
    const install = renderLinux("packaging/linux/after-install.sh");
    const body = install.slice(install.indexOf("<<'BWRAP_PROFILE'\n") + "<<'BWRAP_PROFILE'\n".length, install.indexOf("\nBWRAP_PROFILE\n  if apparmor_parser"));
    expect(body.length).toBeGreaterThan(500);
    const page = readFileSync(join(ROOT, "services", "site", "content", "docs", "security.md"), "utf8");
    expect(page).toContain(body);
    expect(page).toContain("On Ubuntu 24.04, MOSS installs an AppArmor profile, /etc/apparmor.d/moss-bwrap, that lets bubblewrap (/usr/bin/bwrap) create the user namespaces MOSS's sandbox for bots needs, in the same restricted form Ubuntu itself ships from 25.04: bubblewrap may set up the namespace, and what runs inside it gets no capabilities. It changes how bubblewrap works for every program on this computer, and it is removed when the last MOSS package is removed.");
    for (const file of ["apps/desktop/electron-builder.yml", "apps/moss/electron-builder.yml"]) {
      const cfg = Bun.YAML.parse(readFileSync(join(ROOT, file), "utf8")) as { deb: { description: string }; rpm: { description: string } };
      for (const d of [cfg.deb.description, cfg.rpm.description]) expect(d.replace(/\s+/g, " ")).toContain("On Ubuntu 24.04, MOSS installs an AppArmor profile, /etc/apparmor.d/moss-bwrap, that lets bubblewrap (/usr/bin/bwrap) create the user namespaces MOSS's sandbox for bots needs, in the same restricted form Ubuntu itself ships from 25.04: bubblewrap may set up the namespace, and what runs inside it gets no capabilities. It changes how bubblewrap works for every program on this computer, and it is removed when the last MOSS package is removed.");
    }
  });

  test("both debs look for the room before a file is unpacked, and say what is missing", () => {
    for (const file of ["apps/desktop/electron-builder.yml", "apps/moss/electron-builder.yml"]) {
      const cfg = Bun.YAML.parse(readFileSync(join(ROOT, file), "utf8")) as { deb: { fpm?: string[] } };
      expect(cfg.deb.fpm, file).toContain("--before-install=../../packaging/linux/before-install.sh");
    }
    if (process.platform === "win32") return;
    const dir = mkdtempSync(join(tmpdir(), "preinst-"));
    try {
      writeFileSync(join(dir, "control"), "Package: moss-code\nInstalled-Size: 2515000\nDepends: bubblewrap\n");
      /** The script run with a disk that has `free` KiB. */
      const run = (free: number, action = "install") => {
        writeFileSync(join(dir, "df"), `#!/bin/sh\necho head\necho /dev/x 9 9 ${free} 9% /opt\n`);
        chmodSync(join(dir, "df"), 0o755);
        return spawnSync("sh", [join(ROOT, "packaging", "linux", "before-install.sh"), action], { encoding: "utf8", env: { PATH: `${dir}:/usr/bin:/bin`, MOSS_PREINST_CONTROL: join(dir, "control"), DPKG_MAINTSCRIPT_PACKAGE: "moss-code" } });
      };
      const full = run(1_000_000);
      expect([full.status, full.stderr]).toEqual([1, "MOSS Code needs 2.7 GB of free disk space to install, and there is 1.1 GB free where programs are installed.\nFree 1.7 GB or more, then install it again. None of it was installed.\n"]);
      expect([run(1_000_000, "upgrade").status, run(3_000_000).status, run(1_000_000, "abort-upgrade").status]).toEqual([1, 0, 0]);
      // With no control file to read, nothing is asked.
      rmSync(join(dir, "control"));
      expect(run(1_000_000).status).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the deb watches /etc/apparmor.d (a dpkg trigger), for both apps", () => {
    for (const file of ["apps/desktop/electron-builder.yml", "apps/moss/electron-builder.yml"]) {
      const cfg = Bun.YAML.parse(readFileSync(join(ROOT, file), "utf8")) as { deb: { fpm?: string[] } };
      expect(cfg.deb.fpm, file).toContain("--deb-interest-noawait=/etc/apparmor.d");
    }
  });

  test("the deb and the rpm of both apps are packed with zstd, at one level, on every processor", () => {
    const deb = readFileSync(join(ROOT, "packaging", "linux", "zstd-for-deb", "zstd"), "utf8");
    const level = /^exec \/usr\/bin\/zstd -T0 -(\d+) "\$@"$/m.exec(deb)?.[1];
    expect(level).toBeDefined();
    for (const file of ["apps/desktop/electron-builder.yml", "apps/moss/electron-builder.yml"]) {
      const cfg = Bun.YAML.parse(readFileSync(join(ROOT, file), "utf8")) as { deb: { fpm?: string[] }; rpm: { fpm?: string[] } };
      expect(cfg.deb.fpm, file).toContain("--deb-compression=zst");
      expect(cfg.rpm.fpm, file).toContain(`--rpm-tag=%define _binary_payload w${level}T0.zstdio`);
    }
  });

  test("every file of a Linux app is packed with one time, the commit's, so both packages' equal files are equal in that too", () => {
    const dir = mkdtempSync(join(tmpdir(), "one-time-"));
    try {
      mkdirSync(join(dir, "resources", "plugins"), { recursive: true });
      writeFileSync(join(dir, "moss"), "a");
      writeFileSync(join(dir, "resources", "plugins", "b"), "b");
      expect(oneTime(dir, 1_700_000_000)).toBe(2);
      expect([statSync(join(dir, "moss")).mtimeMs, statSync(join(dir, "resources", "plugins", "b")).mtimeMs]).toEqual([1_700_000_000_000, 1_700_000_000_000]);
      expect(packageTime({ SOURCE_DATE_EPOCH: "1700000001" })).toBe(1_700_000_001);
      expect(packageTime({})).toBeGreaterThan(1_700_000_000);
      for (const app of ["apps/desktop", "apps/moss"]) expect(readFileSync(join(ROOT, app, "scripts", "host-helper.mjs"), "utf8"), app).toContain("oneTime(context.appOutDir)");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("both apps installed: each large file that is the same in both is kept once, and anything that differs stays a copy", () => {
    if (process.platform === "win32") return;
    const install = renderLinux("packaging/linux/after-install.sh");
    const block = install.slice(install.indexOf("# --- one_copy begin"), install.indexOf("# --- one_copy end"));
    const dir = mkdtempSync(join(tmpdir(), "one-copy-"));
    try {
      const mine = join(dir, "moss"), other = join(dir, "moss-code"), bin = join(dir, "bin");
      mkdirSync(bin, { recursive: true });
      // macOS has no GNU `stat -c` and may have no `sha256sum`: the same answers from its own.
      if (process.platform === "darwin") {
        writeFileSync(join(bin, "stat"), "#!/bin/sh\nexec /usr/bin/stat -f '%z %Lp %u %g %m' \"$3\"\n");
        chmodSync(join(bin, "stat"), 0o755);
        writeFileSync(join(bin, "sha256sum"), "#!/bin/sh\nexec /usr/bin/shasum -a 256\n");
        chmodSync(join(bin, "sha256sum"), 0o755);
      }
      const then = new Date("2026-01-02T03:04:05Z");
      const put = (root: string, rel: string, text: string, size = 20_000, at = then) => {
        mkdirSync(dirname(join(root, rel)), { recursive: true });
        writeFileSync(join(root, rel), text.padEnd(size, "."));
        utimesSync(join(root, rel), at, at);
      };
      const cases: [string, () => void, boolean][] = [
        ["resources/plugins/a b/same", () => { put(mine, "resources/plugins/a b/same", "same"); put(other, "resources/plugins/a b/same", "same"); }, true],
        ["resources/differs", () => { put(mine, "resources/differs", "mine"); put(other, "resources/differs", "theirs"); }, false],
        ["resources/later", () => { put(mine, "resources/later", "x"); put(other, "resources/later", "x", 20_000, new Date("2026-01-03T00:00:00Z")); }, false],
        ["resources/small", () => { put(mine, "resources/small", "s", 100); put(other, "resources/small", "s", 100); }, false],
        ["chrome-sandbox", () => { put(mine, "chrome-sandbox", "c"); put(other, "chrome-sandbox", "c"); }, false],
      ];
      for (const [, make] of cases) make();
      // MOSS's background host carries MOSS Code's app: its files are MOSS Code's top ones.
      put(mine, "resources/host/resources.pak", "pak");
      put(other, "resources.pak", "pak");
      const run = (a: string, b: string) => spawnSync("bash", ["-c", `${block}\none_copy '${a}' '${b}'`], { encoding: "utf8", env: { PATH: `${bin}:/usr/bin:/bin` } });
      const one = (rel: string, theirs = rel) => statSync(join(mine, rel)).ino === statSync(join(other, theirs)).ino;
      expect(run(mine, join(dir, "not-installed")).status).toBe(0);
      expect(run(mine, other).status).toBe(0);
      for (const [rel, , linked] of cases) expect([rel, one(rel)]).toEqual([rel, linked]);
      expect(one("resources/host/resources.pak", "resources.pak")).toBe(true);
      expect(readFileSync(join(mine, "resources/differs"), "utf8").startsWith("mine")).toBe(true);
      // A package manager replaces a file by name: the other app keeps what it had.
      writeFileSync(join(dir, "new"), "newer");
      renameSync(join(dir, "new"), join(other, "resources/plugins/a b/same"));
      expect(readFileSync(join(mine, "resources/plugins/a b/same"), "utf8").startsWith("same")).toBe(true);
      expect(readdirSync(join(mine, "resources")).filter((f) => f.endsWith(".moss-one"))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the shell's test for 'another profile attaches to bwrap' and the engine's agree on every line", () => {
    if (process.platform === "win32") return;
    const install = renderLinux("packaging/linux/after-install.sh");
    const re = /BWRAP_ATTACH_RE='([^\n]*)'\n/.exec(install)![1]!;
    const lines = [
      "profile bwrap /usr/bin/bwrap flags=(attach_disconnected,mediate_deleted) {", "/usr/bin/bwrap {", "/usr/bin/bwrap flags=(unconfined) {",
      "profile x /{,usr/}bin/bwrap {", "  profile moss @{bin}/bwrap flags=(complain) {", 'profile x "/usr/bin/bwrap" {', "\t/usr/bin/bwrap",
      "  /usr/bin/bwrap ix,", "  /usr/bin/bwrap Px -> flatpak,", "# profile x /usr/bin/bwrap {", "profile bwrap {", "profile x /usr/bin/bwrapper {", "profile x /usr/bin/other flags=(unconfined) {",
    ];
    for (const line of lines) {
      const shell = spawnSync("grep", ["-qE", re], { input: `${line}\n`, encoding: "utf8" }).status === 0;
      expect(shell, line).toBe(BWRAP_ATTACH.test(`${line}\n`));
    }
  });

  /** The profile part of after-install.sh, run against a throwaway /etc/apparmor.d, a fake bwrap, a fake sysctl and fake apparmor tools. */
  function reconcile(o: { sysctl?: "1" | "0" | "none"; probe: "unconfined" | "attached" | "variable" | "fails"; files?: Record<string, string>; ours?: boolean }) {
    const install = renderLinux("packaging/linux/after-install.sh");
    const block = install.slice(install.indexOf("# --- bwrap_profile begin"), install.indexOf("# --- bwrap_profile end"));
    const re = /BWRAP_ATTACH_RE='([^\n]*)'\n/.exec(install)![1]!;
    const dir = mkdtempSync(join(tmpdir(), "mq15-aa-"));
    try {
      const aa = join(dir, "aa"), bin = join(dir, "bin");
      mkdirSync(aa); mkdirSync(bin);
      const log = join(dir, "parser.log");
      writeFileSync(log, "");
      const tool = (name: string, body: string) => { writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, name), 0o755); };
      tool("apparmor_status", "exit 0");
      tool("apparmor_parser", `echo "$*" >> '${log}'; exit 0`);
      // The fake bwrap runs what it is given with the label the case wants: `unconfined`, a stacked profile's, or fails with nothing read.
      const label = { unconfined: "unconfined", attached: "bwrap//&unpriv_bwrap (enforce)", variable: "bwrap-var//&unpriv-var (enforce)", fails: "" }[o.probe];
      tool("fakebwrap", o.probe === "fails" ? "echo 'bwrap: loopback: Failed RTM_NEWADDR' >&2; exit 1" : `echo '${label}'`);
      const sysctl = join(dir, "sysctl");
      if ((o.sysctl ?? "1") !== "none") writeFileSync(sysctl, `${o.sysctl ?? "1"}\n`);
      for (const [name, text] of Object.entries(o.files ?? {})) writeFileSync(join(aa, name), text);
      if (o.ours) writeFileSync(join(aa, "moss-bwrap"), "profile moss-bwrap /usr/bin/bwrap {\n}\n");
      const script = `APPARMOR_DIR='${aa}'\nBWRAP_BIN='${join(bin, "fakebwrap")}'\nUSERNS_SYSCTL_FILE='${sysctl}'\nBWRAP_PROFILE_TARGET='${aa}/moss-bwrap'\nBWRAP_ATTACH_RE='${re}'\n${block}\nbwrap_profile_reconcile`;
      const r = spawnSync("bash", ["-c", script], { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
      return { status: r.status, stderr: r.stderr, installed: existsSync(join(aa, "moss-bwrap")), body: existsSync(join(aa, "moss-bwrap")) ? readFileSync(join(aa, "moss-bwrap"), "utf8") : "", parser: readFileSync(log, "utf8"), left: readdirOf(aa) };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const readdirOf = (d: string): string[] => (spawnSync("ls", [d], { encoding: "utf8" }).stdout ?? "").split("\n").filter((x) => x !== "").sort();

  test("the shell's look for another profile skips our own file and backups, and sees Ubuntu's by its header", () => {
    if (process.platform === "win32") return;
    expect(reconcile({ probe: "fails", files: { chromium: "profile chromium /usr/bin/chromium {\n  /usr/bin/bwrap ix,\n}\n", "bwrap.dpkg-old": "profile x /usr/bin/bwrap {\n}\n" }, ours: true }).installed).toBe(true);
    expect(reconcile({ probe: "fails", files: { "bwrap-userns-restrict": "abi <abi/4.0>,\nprofile bwrap /usr/bin/bwrap flags=(attach_disconnected) {\n}\n" } }).installed).toBe(false);
  });

  test("installs ONLY where the restriction reads 1; where it reads 0 or is missing nothing is installed and ours is removed", () => {
    if (process.platform === "win32") return;
    const on = reconcile({ sysctl: "1", probe: "unconfined" });
    expect(on.installed).toBe(true);
    expect(on.body).toContain("profile moss-bwrap /usr/bin/bwrap");
    expect(on.parser).toContain("--replace");
    for (const sysctl of ["0", "none"] as const) {
      const off = reconcile({ sysctl, probe: "unconfined", ours: true });
      expect(off.installed, sysctl).toBe(false);
      expect(off.parser, sysctl).toContain("--remove");
      expect(reconcile({ sysctl, probe: "unconfined" }).installed, sysctl).toBe(false);
    }
  });

  test("another profile is told by its EFFECT: a label other than `unconfined` inside bwrap means one attaches, whatever the files say", () => {
    if (process.platform === "win32") return;
    // Attached through a variable: no file names bwrap, the label does.
    const variable = reconcile({ probe: "variable", files: { "apparmor.d-style": "@{exec_path} = /usr/bin/bwrap\nprofile bwrap-var @{exec_path} {\n}\n" }, ours: true });
    expect(variable.installed).toBe(false);
    expect(variable.parser).toContain("--remove");
    expect(reconcile({ probe: "attached" }).installed).toBe(false);
    // Nothing attaches (the label is `unconfined`): ours is installed, though some file has the word.
    expect(reconcile({ probe: "unconfined", files: { flatpak: "profile flatpak /usr/bin/flatpak {\n  /usr/bin/bwrap Px,\n}\n" } }).installed).toBe(true);
  });

  test("a probe that cannot run says nothing about a profile: it is not 'attached'; the files decide", () => {
    if (process.platform === "win32") return;
    // Probe fails, no file names bwrap: nothing attaches, install.
    expect(reconcile({ probe: "fails" }).installed).toBe(true);
    // Probe fails, a file does name it: attached, don't.
    expect(reconcile({ probe: "fails", files: { x: "profile x /usr/bin/bwrap {\n}\n" } }).installed).toBe(false);
  });

  test("the bundled plugins go in every app's resources/plugins (the registry's bundledDirs), beside resources/daemon, from the staged tracked files", () => {
    expect(builder.extraResources).toHaveLength(4);
    // The model MOSS runs itself, a folder of its own in both apps (scripts/local-model.ts stages it).
    expect(builder.extraResources[2]).toEqual({ from: "out/local-model", to: "local-model", filter: ["**/*"] });
    expect(mossBuilder.extraResources[2]).toEqual({ from: "../desktop/out/local-model", to: "local-model", filter: ["**/*"] });
    // The licences of what is in the app (scripts/release/desktop-notices.ts makes them in the same build).
    expect(builder.extraResources[3]).toEqual({ from: `out/${LICENSES_DIR}`, to: LICENSES_DIR, filter: ["**/*"] });
    expect(mossBuilder.extraResources.slice(3)).toEqual([{ from: `../desktop/out/${LICENSES_DIR}`, to: LICENSES_DIR, filter: ["**/*"] }]);
    for (const app of ["code", "moss"] as const) expect(requiredFiles(app)).toContain(`/opt/${app === "code" ? "moss-code" : "moss"}/resources/${LICENSES_DIR}/${NOTICES_FILE}`);
    const plugins = builder.extraResources[1];
    expect(plugins.from).toBe(STAGED_PLUGINS.split("\\").join("/"));
    expect(plugins.to).toBe(BUNDLED_PLUGINS_DIR);
    expect(plugins.filter).toEqual(["**/*", "!**/.env", "!**/.env.*", "!**/.DS_Store"]);
    // The repository's plugins/ is what gets staged: each top-level subfolder a plugin, each with its manifest.
    for (const id of BUNDLED_PLUGIN_IDS) expect(existsSync(join(ROOT, "plugins", id, "moss.json"))).toBe(true);
    // The Linux packages must hold each manifest.
    for (const id of BUNDLED_PLUGIN_IDS) expect(REQUIRED_FILES as readonly string[]).toContain(`/opt/moss-code/resources/${BUNDLED_PLUGINS_DIR}/${id}/moss.json`);
  });

  test("the AppArmor profile grants user namespaces to the app's executable alone", () => {
    const profile = renderLinux("packaging/linux/apparmor-profile");
    expect(builder.linux.executableName).toBe(MACROS.executable);
    expect(profile).toContain("profile moss-code /opt/moss-code/moss-code flags=(unconfined) {");
    expect(profile).toContain("  userns,");
  });

  test("and to the mount launcher at its one installed path, named per app (both apps' profiles load side by side)", () => {
    const profile = renderLinux("packaging/linux/apparmor-profile");
    expect(profile).toContain("profile moss-code-mount /opt/moss-code/resources/daemon/moss-mount flags=(unconfined) {");
    const names = [...profile.matchAll(/^profile (\S+) /gm)].map((m) => m[1] ?? "");
    expect(new Set(names).size).toBe(names.length);
    expect(names.every((n) => n.startsWith(MACROS.executable!))).toBe(true);
  });

  test("the daemon and its link sidecar go in every package's resources, side by side, from where build-packages.ts stages them", () => {
    const daemon = ["moss-core", "moss-core.exe", "moss-link", "moss-link.exe", "moss-conpty.exe", "moss-win-launch.exe", "srt-win.exe", "moss-plugin-bun", "moss-plugin-bun.exe", "moss-process-holder", "moss-mount", "moss-screen", "moss-screen-THIRD-PARTY-NOTICES.txt", "MOSS Screen.app/**/*", "moss-screen.exe", "moss-mount.exe", "winfsp-2.2.26323.msi"];
    expect(builder.extraResources[0]).toEqual({ from: "out/daemon", to: "daemon", filter: daemon });
    expect(mossBuilder.extraResources[0]).toEqual({ from: "../desktop/out/daemon", to: "daemon", filter: daemon });
    // Beside the daemon, where the core looks for it (packages/core/src/links/sidecar-binary.ts).
    expect(REQUIRED_FILES as readonly string[]).toContain(`/opt/moss-code/resources/daemon/${linkBinaryName("linux")}`);
    expect(LINK_OUTPUT.endsWith(`/${linkBinaryName("linux")}`)).toBe(true);
    expect(LINK_BUILD.join(" ")).toBe("cargo build --release --locked --manifest-path native/link/Cargo.toml");
    // The mount launcher: beside the daemon, root's and 0755 in both apps' packages.
    expect(MOUNT_BUILD.join(" ")).toBe("cargo build --release --locked --manifest-path native/mount/Cargo.toml");
    expect(MOUNT_OUTPUT).toBe("native/mount/target/release/moss-mount");
    for (const app of ["code", "moss"] as const) {
      const at = `/opt/${app === "code" ? "moss-code" : "moss"}/resources/daemon/moss-mount`;
      expect(requiredFiles(app)).toContain(at);
      expect(executablesOf(app)).toContain(at);
    }
  });

  test("the deb's and the rpm's launcher entry carries Quit, which runs the app with --quit (no tray on stock GNOME)", () => {
    for (const format of ["deb", "rpm"]) {
      expect(builder[format].desktop.entry.Actions, format).toBe("New;Quit;");
      expect(builder[format].desktop.desktopActions.New, format).toEqual({ Name: "New session", "Name[ja]": "新しいセッション", Exec: `/opt/moss-code/${builder.linux.executableName} --new-session` });
      expect(builder[format].desktop.desktopActions.Quit, format).toEqual({ Name: "Quit MOSS Code", "Name[ja]": "MOSS Codeを終了", Exec: `/opt/moss-code/${builder.linux.executableName} --quit` });
    }
  });

  test("both apps can open files and are never made the program a file opens with; folders are MOSS Code's, on the Mac", () => {
    const file = { CFBundleTypeName: "File", CFBundleTypeRole: "Viewer", LSHandlerRank: "Alternate", LSItemContentTypes: ["public.data"] };
    expect(mossBuilder.mac.extendInfo.CFBundleDocumentTypes).toEqual([file]);
    expect(builder.mac.extendInfo.CFBundleDocumentTypes).toEqual([file, { ...file, CFBundleTypeName: "Folder", LSItemContentTypes: ["public.folder"] }]);
    for (const [b, nsh] of [[builder, "installer.nsh"], [mossBuilder, "installer-moss.nsh"]] as const) {
      // electron-builder's own setting takes the kinds over on Windows.
      expect(b.fileAssociations).toBeUndefined();
      expect(b.linux.mimeTypes).toContain("application/pdf");
      expect(b.linux.mimeTypes).not.toContain("inode/directory");
      const code = codeLines(read(`packaging/windows/${nsh}`), ";");
      expect(code).toContain(`WriteRegStr HKCU "Software\\Classes\\*\\OpenWithList\\\${APP_EXECUTABLE_FILENAME}" "" ""`);
      expect(code).toContain(`DeleteRegKey HKCU "Software\\Classes\\*\\OpenWithList\\\${APP_EXECUTABLE_FILENAME}"`);
    }
  });

  test("on macOS the app is a menu-bar app: no Dock icon", () => {
    expect(builder.mac.extendInfo.LSUIElement).toBe(true);
  });

  test("the Windows installer, once there is an app to package, is per user and carries packaging/windows/installer.nsh", () => {
    expect(builder.nsis.perMachine).toBe(false);
    expect(resolve(DESKTOP, builder.nsis.include)).toBe(join(ROOT, "packaging", "windows", "installer.nsh"));
  });
});

describe("winget", () => {
  const values = { version: "1.111.1", url: wingetInstallerUrl("1.111.1"), sha256: "ab".repeat(32), releaseDate: "2026-12-01" };

  test("three manifests, one package, one version, every slot filled", () => {
    const manifests = renderWinget(ROOT, values);
    expect(Object.keys(manifests)).toEqual(["waifucave.MOSSCode.installer.yaml", "waifucave.MOSSCode.locale.en-US.yaml", "waifucave.MOSSCode.yaml"]);
    const parsed = Object.fromEntries(Object.entries(manifests).map(([k, v]) => [k, Bun.YAML.parse(v) as Record<string, any>]));
    for (const m of Object.values(parsed)) {
      expect(m.PackageIdentifier).toBe("waifucave.MOSSCode");
      expect(m.PackageVersion).toBe("1.111.1");
      expect(m.ManifestVersion).toBe("1.28.0");
    }
    expect(parsed["waifucave.MOSSCode.yaml"]!.ManifestType).toBe("version");
    expect(parsed["waifucave.MOSSCode.locale.en-US.yaml"]!.ManifestType).toBe("defaultLocale");
    const installer = parsed["waifucave.MOSSCode.installer.yaml"]!;
    expect(installer.ManifestType).toBe("installer");
    expect(installer.InstallerType).toBe("nullsoft");
    expect(installer.Scope).toBe("user");
    expect(installer.ReleaseDate).toBe("2026-12-01");
    expect(installer.Installers).toEqual([{ Architecture: "x64", InstallerUrl: "https://github.com/waifucave/moss/releases/download/v1.111.1/MOSS-Code-Setup-1.111.1.exe", InstallerSha256: "AB".repeat(32) }]);
  });

  test("every manifest of both apps opens with its schema header, at the manifest version winget-pkgs asks for, and carries no internal comment", () => {
    const kinds: Record<string, string> = { "yaml": "version", "installer.yaml": "installer", "locale.en-US.yaml": "defaultLocale" };
    for (const app of ["code", "moss"] as const) {
      for (const [name, text] of Object.entries(renderWinget(ROOT, { ...values, url: wingetInstallerUrl("1.111.1", app) }, app))) {
        const kind = kinds[name.replace(/^waifucave\.MOSS(Code)?\./, "")]!;
        expect(text.startsWith(`# yaml-language-server: $schema=https://aka.ms/winget-manifest.${kind}.1.28.0.schema.json\n`), name).toBe(true);
        expect(text.split("\n").filter((l) => l.startsWith("#") && !l.startsWith("# yaml-language-server:")), name).toEqual([]);
      }
    }
  });

  test("MOSS's package: id, name, moniker and the same installer type; MOSS Code's has `moss-code`", () => {
    const moss = renderWinget(ROOT, { ...values, url: wingetInstallerUrl("1.111.1", "moss") }, "moss");
    expect(Object.keys(moss)).toEqual(["waifucave.MOSS.installer.yaml", "waifucave.MOSS.locale.en-US.yaml", "waifucave.MOSS.yaml"]);
    const locale = Bun.YAML.parse(moss["waifucave.MOSS.locale.en-US.yaml"]!) as Record<string, any>;
    expect(locale).toMatchObject({ PackageIdentifier: "waifucave.MOSS", PackageName: "MOSS", Publisher: "waifucave", Moniker: "moss" });
    expect((Bun.YAML.parse(moss["waifucave.MOSS.installer.yaml"]!) as Record<string, any>).InstallerType).toBe("nullsoft");
    const code = Bun.YAML.parse(renderWinget(ROOT, values)["waifucave.MOSSCode.locale.en-US.yaml"]!) as Record<string, any>;
    expect(code).toMatchObject({ PackageName: "MOSS Code", Moniker: "moss-code" });
  });

  test("bad values are refused, never written", () => {
    expect(() => renderWinget(ROOT, { ...values, version: "1.111" })).toThrow(/N\.N\.N/);
    expect(() => renderWinget(ROOT, { ...values, sha256: "zz" })).toThrow(/sha256/);
    expect(() => renderWinget(ROOT, { ...values, releaseDate: "Dec 1" })).toThrow(/YYYY-MM-DD/);
    expect(() => renderWinget(ROOT, { ...values, url: "http://x" })).toThrow(/https/);
  });
});

describe("the Homebrew casks", () => {
  test("both need macOS 26 or later on Apple silicon, and carry no internal comment (lane names, spec sections, file names of the repo)", () => {
    for (const rel of ["packaging/moss-code.rb.tmpl", "packaging/moss.rb.tmpl"]) {
      const text = read(rel);
      expect(text, rel).toContain('depends_on arch: :arm64');
      expect(text, rel).toContain("depends_on macos: :tahoe");
      expect(text.startsWith("cask "), rel).toBe(true);
      // Homebrew's stanza order: auto_updates, then depends_on, then the app.
      expect(text.indexOf("auto_updates true"), rel).toBeLessThan(text.indexOf("depends_on arch"));
      expect(text.indexOf("depends_on macos"), rel).toBeLessThan(text.indexOf("\n  app \""));
      // brew style's line length.
      expect(text.split("\n").filter((l) => l.length > 118), rel).toEqual([]);
      const comments = text.split("\n").filter((l) => l.trim().startsWith("#")).join("\n");
      expect(comments, rel).not.toMatch(/\blane\b|spec §|§|\.tmpl|scripts\/|release-lib|caskFrom|electron-updater|owner's/i);
    }
  });

  test("renders with every slot filled, and keeps the user's ~/.moss out of zap", () => {
    const cask = caskFrom(read("packaging/moss-code.rb.tmpl"), { version: "1.111.1", sha256: "ab".repeat(32), url: "unused" });
    expect(cask).not.toMatch(/\{\{\w+\}\}/);
    expect(cask).toContain('version "1.111.1"');
    const zap = cask.slice(cask.indexOf("zap trash:"));
    expect(zap).not.toContain("~/.moss");
  });
});

describe("build-packages.ts", () => {
  test("a test-marked core is refused by the package gate; a real one passes it", () => {
    const bytes = (t: string) => new TextEncoder().encode(t);
    expect(packagedCoreProblems(bytes("an engine with neither mark"))).toEqual([]);
    expect(packagedCoreProblems(bytes(`x ${TEST_BUILD_LABEL} y ${TEST_BUILD_SENTINEL} z`)).join("\n")).toContain("a package never carries a test-marked core");
    expect(packagedCoreProblems(bytes(`x ${TEST_BUILD_LABEL} y`))).toHaveLength(1);
  });
  test("arguments: the host's architecture by default, every format, and nothing unknown", () => {
    expect(parseBuildPackagesArgs([], "x64")).toEqual({ arches: ["x64"], formats: ["deb", "rpm", "AppImage"], channel: "latest", check: false, dryRun: false });
    expect(parseBuildPackagesArgs(["--arch", "arm64", "--formats=deb", "--channel", "beta", "--check"], "arm64")).toEqual({ arches: ["arm64"], formats: ["deb"], channel: "beta", check: true, dryRun: false });
    expect(() => parseBuildPackagesArgs(["--channel", "nightly"], "x64")).toThrow(/latest or beta/);
    // One machine builds its own architecture (moss-link builds natively); a dry run may print any.
    expect(() => parseBuildPackagesArgs(["--arch", "x64,arm64"], "x64")).toThrow(/build arm64 on a machine of that architecture/);
    expect(parseBuildPackagesArgs(["--arch", "x64,arm64", "--dry-run"], "x64").arches).toEqual(["x64", "arm64"]);
    expect(() => parseBuildPackagesArgs([], "ia32")).toThrow(/--arch/);
    expect(() => parseBuildPackagesArgs(["--formats", "snap"], "x64")).toThrow(/not snap/);
    expect(() => parseBuildPackagesArgs(["--sign"], "x64")).toThrow(/unknown argument/);
  });

  test("electron-builder packages one architecture at a time and never publishes", () => {
    expect(electronBuilderArgs("arm64", ["deb", "rpm"])).toEqual(["electron-builder", "--linux", "deb", "rpm", "--arm64", "--publish", "never", "-c.productName=moss-code", "-c.publish.channel=latest"]);
    expect(electronBuilderArgs("x64", ["AppImage"], "beta")).toEqual(["electron-builder", "--linux", "AppImage", "--x64", "--publish", "never", "-c.productName=moss-code", "-c.publish.channel=beta"]);
    expect(packageArchNames("x64")).toEqual({ deb: "amd64", rpm: "x86_64", appImage: "x86_64" });
    expect(packageArchNames("arm64")).toEqual({ deb: "arm64", rpm: "aarch64", appImage: "arm64" });
  });

  test("a built package recommends what computer use works with, and requires none of it", () => {
    const deb = "libappindicator3-1, gnome-keyring, python3-gi, gir1.2-atspi-2.0, gir1.2-gtk-3.0, xdotool, xclip\n";
    const rpm = "python3-gobject\nxclip\nxdotool >= 3\n";
    expect(checkRecommended("deb", deb, "libgtk-3-0, bubblewrap")).toEqual([]);
    expect(checkRecommended("rpm", rpm, "gtk3\n(libXtst or libXtst6)\n/bin/sh\n")).toEqual([]);
    expect(checkRecommended("deb", deb.replace(", xclip", ""), "libgtk-3-0, xdotool (>= 3)")).toEqual(["deb: it requires xdotool, which it should only recommend", "deb: it doesn't recommend xclip"]);
    expect(checkRecommended("rpm", "", "")).toHaveLength(3);
  });

  test("a package is checked for the daemon, the link sidecar, plugin Bun, the AppArmor profile and packaging/linux's after-install", () => {
    const debListing = [
      "drwxr-xr-x root/root 0 2026-11-05 12:00 ./opt/moss-code/",
      "-rwxr-xr-x root/root 100 2026-11-05 12:00 ./opt/moss-code/moss-code",
      "-rwxr-xr-x root/root 100 2026-11-05 12:00 ./opt/moss-code/resources/daemon/moss-core",
      "-rwxr-xr-x root/root 100 2026-11-05 12:00 ./opt/moss-code/resources/daemon/moss-link",
      "-rwxr-xr-x root/root 100 2026-11-05 12:00 ./opt/moss-code/resources/daemon/moss-plugin-bun",
      "-rwxr-xr-x root/root 100 2026-11-05 12:00 ./opt/moss-code/resources/daemon/moss-mount",
      "-rw-r--r-- root/root 100 2026-11-05 12:00 ./opt/moss-code/resources/apparmor-profile",
      "-rw-r--r-- root/root 100 2026-11-05 12:00 ./opt/moss-code/resources/plugins/moss/moss.json",
      "-rw-r--r-- root/root 100 2026-11-05 12:00 ./opt/moss-code/resources/plugins/alpha/moss.json",
      "-rw-r--r-- root/root 100 2026-11-05 12:00 ./opt/moss-code/resources/licenses/THIRD-PARTY-NOTICES.txt",
      "-rwxr-xr-x root/root 100 2026-11-05 12:00 ./opt/moss-code/chrome-sandbox",
      "lrwxrwxrwx root/root 0 2026-11-05 12:00 ./opt/moss-code/libvk.so -> libvulkan.so.1",
    ].join("\n");
    const scripts = `CLI='${AFTER_INSTALL_MARK}'\napparmor_parser --replace x`;
    expect(checkPackage("deb", debListing, scripts)).toEqual([]);
    const rpmListing = [
      "-rwxr-xr-x    1 root     root          100 Nov  5 12:00 /opt/moss-code/moss-code",
      "-rw-r--r--    1 root     root          100 Nov  5 12:00 /opt/moss-code/resources/apparmor-profile",
    ].join("\n");
    expect(checkPackage("rpm", rpmListing, scripts)).toEqual(["rpm: /opt/moss-code/resources/daemon/moss-core is missing", "rpm: /opt/moss-code/resources/daemon/moss-link is missing", "rpm: /opt/moss-code/resources/daemon/moss-plugin-bun is missing",
      "rpm: /opt/moss-code/resources/daemon/moss-mount is missing", "rpm: /opt/moss-code/resources/plugins/moss/moss.json is missing", "rpm: /opt/moss-code/resources/plugins/alpha/moss.json is missing", "rpm: /opt/moss-code/resources/licenses/THIRD-PARTY-NOTICES.txt is missing"]);
    expect(checkPackage("deb", debListing, "ln -sf /opt/moss-code/moss-code /usr/bin/moss")).toEqual([
      `deb: its after-install script is not packaging/linux/after-install.sh (no ${AFTER_INSTALL_MARK})`,
      "deb: its scripts never load the AppArmor profile",
    ]);
  });

  test("and for its file modes: the app, the daemon and the sidecar 0755 and root's, nothing world-writable, nothing set-user-ID", () => {
    const base = [
      "-rwxr-xr-x root/root 100 2026-11-05 12:00 ./opt/moss-code/moss-code",
      "-rwxr-xr-x root/root 100 2026-11-05 12:00 ./opt/moss-code/resources/daemon/moss-core",
      "-rw-r--r-- root/root 100 2026-11-05 12:00 ./opt/moss-code/resources/apparmor-profile",
      "-rwxr-xr-x root/root 100 2026-11-05 12:00 ./opt/moss-code/resources/daemon/moss-link",
      "-rwxr-xr-x root/root 100 2026-11-05 12:00 ./opt/moss-code/resources/daemon/moss-plugin-bun",
      "-rw-r--r-- root/root 100 2026-11-05 12:00 ./opt/moss-code/resources/plugins/moss/moss.json",
      "-rw-r--r-- root/root 100 2026-11-05 12:00 ./opt/moss-code/resources/plugins/alpha/moss.json",
      "-rwxr-xr-x root/root 100 2026-11-05 12:00 ./opt/moss-code/resources/daemon/moss-mount",
      "-rw-r--r-- root/root 100 2026-11-05 12:00 ./opt/moss-code/resources/licenses/THIRD-PARTY-NOTICES.txt",
    ];
    const scripts = `CLI='${AFTER_INSTALL_MARK}'\napparmor_parser --replace x`;
    const swap = (i: number, line: string) => base.map((l, j) => (j === i ? line : l)).join("\n");
    expect(checkPackage("deb", swap(1, "-rwxrwxr-x root/root 100 2026-11-05 12:00 ./opt/moss-code/resources/daemon/moss-core"), scripts))
      .toEqual(["deb: /opt/moss-code/resources/daemon/moss-core is -rwxrwxr-x root/root, not -rwxr-xr-x root/root"]);
    expect(checkPackage("deb", swap(0, "-rwxr-xr-x builder/builder 100 2026-11-05 12:00 ./opt/moss-code/moss-code"), scripts))
      .toEqual(["deb: /opt/moss-code/moss-code is -rwxr-xr-x builder/builder, not -rwxr-xr-x root/root"]);
    expect(checkPackage("deb", swap(3, "-rw-r--r-- root/root 100 2026-11-05 12:00 ./opt/moss-code/resources/daemon/moss-link"), scripts))
      .toEqual(["deb: /opt/moss-code/resources/daemon/moss-link is -rw-r--r-- root/root, not -rwxr-xr-x root/root"]);
    // The mount launcher writable by its group: a command could rewrite what runs before its own sandbox.
    expect(checkPackage("deb", swap(7, "-rwxrwxr-x root/root 100 2026-11-05 12:00 ./opt/moss-code/resources/daemon/moss-mount"), scripts))
      .toEqual(["deb: /opt/moss-code/resources/daemon/moss-mount is -rwxrwxr-x root/root, not -rwxr-xr-x root/root"]);
    expect(checkPackage("deb", [...base, "-rw-rw-rw- root/root 1 2026-11-05 12:00 ./opt/moss-code/resources/app.asar"].join("\n"), scripts))
      .toEqual(["deb: /opt/moss-code/resources/app.asar is world-writable (-rw-rw-rw-)"]);
    expect(checkPackage("deb", [...base, "-rwsr-xr-x root/root 1 2026-11-05 12:00 ./opt/moss-code/chrome-sandbox"].join("\n"), scripts))
      .toEqual(["deb: /opt/moss-code/chrome-sandbox is set-user-ID or set-group-ID (-rwsr-xr-x)"]);
    // rpm -qlvp's spelling, a link among them: a link's lrwxrwxrwx is not a world-writable file.
    const rpm = [
      "-rwxr-xr-x    1 root     root          100 Nov  5 12:00 /opt/moss-code/moss-code",
      "-rwxr-xr-x    1 root     root          100 Nov  5  2026 /opt/moss-code/resources/daemon/moss-core",
      "-rwxr-xr-x    1 root     root          100 Nov  5  2026 /opt/moss-code/resources/daemon/moss-link",
      "-rwxr-xr-x    1 root     root          100 Nov  5  2026 /opt/moss-code/resources/daemon/moss-plugin-bun",
      "-rw-r--r--    1 root     root          100 Nov  5 12:00 /opt/moss-code/resources/apparmor-profile",
      "lrwxrwxrwx    1 root     root           14 Nov  5 12:00 /opt/moss-code/libvk.so -> libvulkan.so.1",
      "-rwxr-sr-x    1 root     root          100 Nov  5 12:00 /opt/moss-code/helper",
    ].join("\n");
    expect(parseListing("rpm", rpm).map((e) => e.path)).toEqual(["/opt/moss-code/moss-code", "/opt/moss-code/resources/daemon/moss-core", "/opt/moss-code/resources/daemon/moss-link", "/opt/moss-code/resources/daemon/moss-plugin-bun", "/opt/moss-code/resources/apparmor-profile", "/opt/moss-code/libvk.so", "/opt/moss-code/helper"]);
    const plugins = ["moss", "alpha"].map((id) => `-rw-r--r--    1 root     root          100 Nov  5 12:00 /opt/moss-code/resources/plugins/${id}/moss.json`);
    plugins.push("-rwxr-xr-x    1 root     root          100 Nov  5  2026 /opt/moss-code/resources/daemon/moss-mount", "-rw-r--r--    1 root     root          100 Nov  5 12:00 /opt/moss-code/resources/licenses/THIRD-PARTY-NOTICES.txt");
    expect(checkPackage("rpm", [rpm, ...plugins].join("\n"), scripts)).toEqual(["rpm: /opt/moss-code/helper is set-user-ID or set-group-ID (-rwxr-sr-x)"]);
  });

  test("after-remove acts on a removal only, never on an upgrade (the rpm runs it after the new version's after-install)", () => {
    if (process.platform === "win32") return;
    const dir = mkdtempSync(join(tmpdir(), "moss-after-remove-"));
    const log = join(dir, "calls.log");
    writeFileSync(join(dir, "update-alternatives"), `#!/bin/sh\necho "update-alternatives $*" >> '${log}'\n`, { mode: 0o755 });
    const run = (arg: string): string => {
      writeFileSync(log, "");
      const r = spawnSync("bash", ["-s", arg], { input: renderLinux("packaging/linux/after-remove.sh"), env: { ...process.env, PATH: `${dir}:${process.env.PATH ?? ""}` }, encoding: "utf8" });
      expect(r.status, r.stderr).toBe(0);
      return readFileSync(log, "utf8");
    };
    for (const arg of ["upgrade", "failed-upgrade", "1", "2"]) expect(run(arg), arg).toBe("");
    for (const arg of ["remove", "purge", "0"]) expect(run(arg), arg).toBe(`update-alternatives --remove moss ${AFTER_INSTALL_MARK}\n`);
  });
});

// ---- MOSS, the second app (the release wave, lane RP): its Linux packages, Windows installer, cask and winget package ----

const mossBuilder = Bun.YAML.parse(read("apps/moss/electron-builder.yml")) as Record<string, any>;

describe("MOSS's Linux packages (apps/moss/electron-builder.yml and packaging/linux, shared with MOSS Code's)", () => {
  test("the deb and the rpm are `moss`, file and package, the folder /opt/moss, the program moss-app", () => {
    expect(mossBuilder.deb.packageName).toBe("moss");
    expect(mossBuilder.rpm.packageName).toBe("moss");
    expect(mossBuilder.deb.artifactName).toBe("moss_${version}_${arch}.${ext}");
    expect(mossBuilder.rpm.artifactName).toBe("moss-${version}.${arch}.${ext}");
    expect(mossBuilder.appImage.artifactName).toBe("MOSS-${version}-${arch}.AppImage");
    expect(mossBuilder.linux.executableName).toBe("moss-app");
    expect(electronBuilderArgs("x64", ["deb"], "latest", "moss")).toContain("-c.productName=moss");
    expect(electronBuilderArgs("x64", ["deb"], "latest")).toContain("-c.productName=moss-code");
    expect(mossBuilder.linux.icon).toBe("build/icons");
    for (const n of [16, 24, 32, 48, 64, 128, 256, 512]) expect(existsSync(join(ROOT, "apps", "moss", "build", "icons", `${n}x${n}.png`)), `${n}`).toBe(true);
  });

  test("they run the same scripts and profile as MOSS Code's, with the same dependencies, and their own launcher entry with Quit", () => {
    for (const format of ["deb", "rpm"] as const) {
      for (const k of ["afterInstall", "afterRemove", "appArmorProfile", "depends"] as const) expect(mossBuilder[format][k], `${format} ${k}`).toEqual(builder[format][k]);
      expect(mossBuilder[format].desktop.entry).toEqual({ Name: "MOSS", Actions: "New;Quit;" });
      expect(mossBuilder[format].desktop.desktopActions.New).toEqual({ Name: "New bot", "Name[ja]": "新しいボット", Exec: "/opt/moss/moss-app --new-bot" });
      expect(mossBuilder[format].desktop.desktopActions.Quit).toEqual({ Name: "Quit MOSS", "Name[ja]": "MOSSを終了", Exec: "/opt/moss/moss-app --quit" });
    }
    expect(mossBuilder.deb.recommends).toEqual(builder.deb.recommends);
    expect(mossBuilder.rpm.fpm).toEqual(builder.rpm.fpm);
    // What computer use works with is recommended, never required.
    for (const name of COMPUTER_USE_PACKAGES.deb) expect([name, builder.deb.recommends.includes(name), builder.deb.depends.includes(name)]).toEqual([name, true, false]);
    for (const name of COMPUTER_USE_PACKAGES.rpm) expect([name, builder.rpm.fpm.includes(`--rpm-tag=Recommends: ${name}`), builder.rpm.depends.includes(name)]).toEqual([name, true, false]);
    expect(mossBuilder.deb.depends).toContain("bubblewrap");
    expect(mossBuilder.deb.depends).toContain("libsecret-1-0");
  });

  test("a package of MOSS is checked for what it holds: the daemon, the sidecar, plugin Bun, the profile, the tree AND the host", () => {
    expect(requiredFiles("moss")).toEqual(expect.arrayContaining(["/opt/moss/resources/daemon/moss-core", "/opt/moss/resources/daemon/moss-link", "/opt/moss/moss-app", "/opt/moss/resources/host/moss-host", "/opt/moss/resources/host/resources/app.asar"]));
    expect(requiredFiles("code")).toEqual([...REQUIRED_FILES]);
    expect(requiredFiles("code")).not.toContain("/opt/moss/resources/host/moss-host");
    const listing = [
      ...requiredFiles("moss").filter((f) => f !== "/opt/moss/resources/host/moss-host").map((f) => `${executablesOf("moss").includes(f) ? "-rwxr-xr-x" : "-rw-r--r--"} root/root 100 2026-11-05 12:00 .${f}`),
      "hrwxr-xr-x root/root 0 2026-11-05 12:00 ./opt/moss/resources/host/moss-host link to ./opt/moss/moss-app",
    ].join("\n");
    const scripts = "ln -sf /opt/moss/resources/daemon/moss-core /usr/bin/moss; apparmor_parser --replace";
    expect(checkPackage("deb", listing, scripts, "moss")).toEqual([]);
    // The host is MOSS's own program under another name: held once, as a hard link.
    expect(parseListing("deb", listing).at(-1)).toEqual({ mode: "-rwxr-xr-x", owner: "root", group: "root", path: "/opt/moss/resources/host/moss-host", link: true });
    expect(checkPackage("deb", listing.replace("hrwxr-xr-x root/root 0 2026-11-05 12:00 ./opt/moss/resources/host/moss-host link to ./opt/moss/moss-app", "-rwxr-xr-x root/root 100 2026-11-05 12:00 ./opt/moss/resources/host/moss-host"), scripts, "moss"))
      .toEqual(["deb: MOSS and the host it carries are the same program, and it is packed twice"]);
    // MOSS Code's package must not pass for MOSS's, nor the other way round.
    expect(checkPackage("deb", listing, scripts, "code").length).toBeGreaterThan(0);
    expect(checkPackage("deb", listing.replace("hrwxr-xr-x", "hrw-r--r--"), scripts, "moss"))
      .toEqual(["deb: /opt/moss/resources/host/moss-host is -rw-r--r-- root/root, not -rwxr-xr-x root/root"]);
    expect(checkPackage("deb", listing.split("\n").filter((l) => !l.includes("/resources/host/")).join("\n"), scripts, "moss"))
      .toEqual(["deb: /opt/moss/resources/host/moss-host is missing", "deb: /opt/moss/resources/host/resources/app.asar is missing"]);
    expect(checkPackage("deb", listing, "ln -sf /opt/moss-code/resources/daemon/moss-core /usr/bin/moss; apparmor_parser", "moss")).toEqual(["deb: its after-install script is not packaging/linux/after-install.sh (no /opt/moss/resources/daemon/moss-core)"]);
  });

  test("the shared scripts never take another package's `moss` link, and give it back when the owner is removed", () => {
    const install = read("packaging/linux/after-install.sh");
    // The fallback without update-alternatives links only when nothing is there; with it, a failed registration never overwrites a link.
    expect(install).toContain("[ -e '/usr/bin/moss' ] || ln -sf \"$CLI\" '/usr/bin/moss'");
    expect(install).not.toMatch(/^\s*ln -sf "\$CLI" '\/usr\/bin\/moss'\s*$/m);
    const remove = read("packaging/linux/after-remove.sh");
    expect(remove).toContain(`[ "$(readlink '/usr/bin/moss' 2>/dev/null)" = "$CLI" ]`);
    expect(remove).toContain("/opt/moss-code/resources/daemon/moss-core /opt/moss/resources/daemon/moss-core");
    // The host's sandbox helper too (MOSS carries MOSS Code's app, with its own chrome-sandbox).
    expect(install).toContain("/opt/${sanitizedProductName}/resources/host/chrome-sandbox");
  });

  test("the scripts, run on a stand-in filesystem without update-alternatives, leave `moss` working through either removal order", () => {
    if (process.platform === "win32") return;
    // The scripts' own link logic, run as written: only the paths are the stand-in's (the macros filled, then each fixed path replaced once).
    if (spawnSync("bash", ["-c", "command -v update-alternatives"], { env: { PATH: "/usr/bin:/bin" } }).status === 0) return; // Debian's own: CI's Fedora container covers this branch
    const work = mkdtempSync(join(tmpdir(), "moss-after-scripts-"));
    try {
      const codeCli = join(work, "opt", "moss-code", "daemon", "moss-core"), mossCli = join(work, "opt", "moss", "daemon", "moss-core");
      const link = join(work, "usr-bin-moss");
      for (const f of [codeCli, mossCli]) { mkdirSync(join(f, ".."), { recursive: true }); writeFileSync(f, "#!/bin/sh\necho moss\n", { mode: 0o755 }); }
      const prepare = (rel: string, cli: string): string => renderLinux(rel)
        .replaceAll("'/usr/bin/moss'", `'${link}'`)
        .replaceAll("/opt/moss-code/resources/daemon/moss-core /opt/moss/resources/daemon/moss-core", `${codeCli} ${mossCli}`)
        .replace(`CLI='/opt/moss-code/resources/daemon/moss-core'`, `CLI='${cli}'`);
      const head = (text: string, upTo: string): string => text.slice(0, text.indexOf(upTo));
      const install = (cli: string): void => {
        expect(spawnSync("bash", ["-c", head(prepare("packaging/linux/after-install.sh", cli), "# The SUID Chromium sandbox helper")], { env: { PATH: "/usr/bin:/bin" }, encoding: "utf8" }).status).toBe(0);
      };
      const remove = (cli: string): void => {
        rmSync(cli); // the package's files go before its after-remove runs (dpkg's postrm, rpm's %postun)
        // Past the script's `case` (it acts on a removal only): the link logic, from `CLI=` to the profile.
        const text = prepare("packaging/linux/after-remove.sh", cli);
        const body = text.slice(text.indexOf("CLI="), text.indexOf("APPARMOR_PROFILE_DEST="));
        expect(spawnSync("bash", ["-c", body], { env: { PATH: "/usr/bin:/bin" }, encoding: "utf8" }).status).toBe(0);
      };
      install(codeCli);
      install(mossCli);
      expect(readlinkSync(link)).toBe(codeCli); // the first owns the link; the second never overwrote it
      remove(codeCli); // the owner goes: the link moves to the other app's daemon
      expect(readlinkSync(link)).toBe(mossCli);
      remove(mossCli);
      expect(existsSync(link)).toBe(false);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  test("with update-alternatives, another package's `moss` link is left and said; ours from before is replaced", () => {
    if (process.platform === "win32") return;
    const work = mkdtempSync(join(tmpdir(), "moss-after-link-"));
    try {
      const link = join(work, "usr-bin-moss"), managed = join(work, "etc-alternatives-moss"), log = join(work, "calls.log");
      const ours = join(work, "opt", "moss", "daemon", "moss-core"), other = join(work, "other-moss");
      for (const f of [ours, other]) { mkdirSync(join(f, ".."), { recursive: true }); writeFileSync(f, "#!/bin/sh\necho moss\n", { mode: 0o755 }); }
      symlinkSync(other, managed);
      writeFileSync(join(work, "update-alternatives"), `#!/bin/sh\necho "update-alternatives $*" >> '${log}'\n`, { mode: 0o755 });
      // The script's own link lines, from `CLI=` to the install marker; only the paths are the stand-in's.
      const text = renderLinux("packaging/linux/after-install.sh");
      const block = text.slice(text.indexOf("CLI='/opt/"), text.indexOf("# The install marker"))
        .replaceAll("'/usr/bin/moss'", `'${link}'`).replaceAll("'/etc/alternatives/moss'", `'${managed}'`)
        .replace("/opt/moss-code/resources/daemon/moss-core|/opt/moss/resources/daemon/moss-core)", `${ours})`);
      const run = (target: string): { link: string; asked: boolean; said: string } => {
        rmSync(link, { force: true });
        writeFileSync(log, "");
        symlinkSync(target, link);
        const r = spawnSync("bash", ["-c", block], { env: { PATH: `${work}:/usr/bin:/bin` }, encoding: "utf8" });
        expect(r.status, r.stderr).toBe(0);
        return { link: existsSync(link) ? readlinkSync(link) : "", asked: readFileSync(log, "utf8") !== "", said: r.stdout };
      };
      const theirs = run(other);
      expect([theirs.link, theirs.asked]).toEqual([other, false]);
      expect(theirs.said).toContain("another program's link");
      // A link of ours from before goes (the stand-in alternatives makes nothing in its place), and ours that is managed stays.
      expect([run(ours).link, run(ours).asked]).toEqual(["", true]);
      expect([run(managed).link, run(managed).asked]).toEqual([managed, true]);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  test("the AppArmor profile grants user namespaces to the app's executable and to the host MOSS carries", () => {
    const profile = renderLinux("packaging/linux/apparmor-profile");
    expect(profile).toContain("profile moss-code-host /opt/moss-code/resources/host/moss-host flags=(unconfined) {");
    // The app, the host, and the cross-computer mount launcher: nothing else gets a user namespace.
    expect(profile.match(/userns,/g)?.length).toBe(3);
    const forMoss = read("packaging/linux/apparmor-profile").replaceAll("${executable}", "moss-app").replaceAll("${sanitizedProductName}", "moss");
    expect(forMoss).toContain("profile moss-app /opt/moss/moss-app flags=(unconfined) {");
    expect(forMoss).toContain("profile moss-app-host /opt/moss/resources/host/moss-host flags=(unconfined) {");
    expect(forMoss).toContain("profile moss-app-mount /opt/moss/resources/daemon/moss-mount flags=(unconfined) {");
  });
});

describe("the headless browser's AppArmor profile: one file for the machine, whichever MOSS packages are installed", () => {
  const BODY_START = "<<'BROWSER_PROFILE'\n";
  const profileText = (): string => {
    const install = renderLinux("packaging/linux/after-install.sh");
    return install.slice(install.indexOf(BODY_START) + BODY_START.length, install.indexOf("\nBROWSER_PROFILE\n"));
  };

  test("the profile grants user namespaces to the headless shell's one path under the default home, and nothing else", () => {
    const text = profileText();
    expect(text).toContain("profile moss-browser @{HOME}.moss/browser/run/shared-*/chrome-headless-shell-linux{64,-arm64}/chrome-headless-shell flags=(unconfined) {");
    expect(text).toContain("abi <abi/4.0>,");
    expect(text).toContain("include <tunables/global>");
    expect(text).toContain("include if exists <local/moss-browser>");
    expect(text.match(/^\s*userns,/gm)?.length).toBe(1);
    expect(text.match(/^profile /gm)?.length).toBe(1);
  });

  test("it is the same text and the same name from MOSS and MOSS Code (no app's macro in it), so the two packages never make two profiles for one path", () => {
    expect(profileText()).not.toContain("${");
    const raw = read("packaging/linux/after-install.sh");
    const forMoss = raw.replaceAll("${executable}", "moss-app").replaceAll("${sanitizedProductName}", "moss");
    const forCode = raw.replaceAll("${executable}", "moss-code").replaceAll("${sanitizedProductName}", "moss-code");
    const body = (t: string): string => t.slice(t.indexOf(BODY_START), t.indexOf("\nBROWSER_PROFILE\n"));
    expect(body(forMoss)).toBe(body(forCode));
    expect(read("packaging/linux/apparmor-profile")).not.toContain("chrome-headless-shell");
    expect(renderLinux("packaging/linux/after-install.sh")).toContain("BROWSER_PROFILE_TARGET=\"$APPARMOR_DIR/moss-browser\"");
  });

  /** The browser part of after-install.sh, run against a throwaway /etc/apparmor.d, a fake sysctl and fake apparmor tools. */
  function browser(o: { sysctl: "1" | "0" | "none"; parse?: "ok" | "fails"; runs: number; ours?: boolean }) {
    const install = renderLinux("packaging/linux/after-install.sh");
    const block = install.slice(install.indexOf("# --- browser_profile begin"), install.indexOf("# --- browser_profile end"));
    const dir = mkdtempSync(join(tmpdir(), "l1-browser-aa-"));
    try {
      const aa = join(dir, "aa"), bin = join(dir, "bin");
      mkdirSync(aa); mkdirSync(bin);
      const log = join(dir, "parser.log");
      writeFileSync(log, "");
      const tool = (name: string, body: string) => { writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, name), 0o755); };
      tool("apparmor_status", "exit 0");
      tool("apparmor_parser", `echo "$*" >> '${log}'; ${o.parse === "fails" ? 'case "$*" in *--skip-kernel-load*) exit 1;; esac;' : ""} exit 0`);
      const sysctl = join(dir, "sysctl");
      if (o.sysctl !== "none") writeFileSync(sysctl, `${o.sysctl}\n`);
      if (o.ours) writeFileSync(join(aa, "moss-browser"), "old\n");
      const script = `APPARMOR_DIR='${aa}'\nUSERNS_SYSCTL_FILE='${sysctl}'\nBROWSER_PROFILE_TARGET='${aa}/moss-browser'\n${block}\n${"browser_profile_reconcile\n".repeat(o.runs)}`;
      const r = spawnSync("bash", ["-c", script], { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
      const file = join(aa, "moss-browser");
      return { status: r.status, body: existsSync(file) ? readFileSync(file, "utf8") : undefined, parser: readFileSync(log, "utf8"), left: readdirOf(aa) };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const readdirOf = (d: string): string[] => (spawnSync("ls", [d], { encoding: "utf8" }).stdout ?? "").split("\n").filter((x) => x !== "").sort();

  test("where the restriction reads 1: one file, whatever number of packages ran the script; loaded with --replace; no leftovers", () => {
    if (process.platform === "win32") return;
    const r = browser({ sysctl: "1", runs: 2, ours: true });
    expect(r.status).toBe(0);
    expect(r.left).toEqual(["moss-browser"]);
    expect(r.body).toBe(`${profileText()}\n`);
    expect(r.parser).toContain("--replace");
  });

  test("where the restriction reads 0 or is missing nothing is installed and ours is removed; a profile this AppArmor can't parse is skipped", () => {
    if (process.platform === "win32") return;
    for (const sysctl of ["0", "none"] as const) {
      const r = browser({ sysctl, runs: 1, ours: true });
      expect(r.left, sysctl).toEqual([]);
      expect(r.parser, sysctl).toContain("--remove");
      expect(browser({ sysctl, runs: 1 }).left, sysctl).toEqual([]);
    }
    const bad = browser({ sysctl: "1", parse: "fails", runs: 1 });
    expect(bad.status).toBe(0);
    expect(bad.left).toEqual([]);
  });

  test("after-remove takes the file with the LAST MOSS package only, and a removal of either app leaves it while the other's daemon is there", () => {
    if (process.platform === "win32") return;
    const remove = renderLinux("packaging/linux/after-remove.sh");
    expect(remove).toContain("BROWSER_PROFILE_DEST='/etc/apparmor.d/moss-browser'");
    const tail = remove.slice(remove.indexOf("BROWSER_PROFILE_DEST="));
    const dir = mkdtempSync(join(tmpdir(), "l1-browser-rm-"));
    try {
      const bin = join(dir, "bin"), dest = join(dir, "moss-browser"), mine = join(dir, "mine-core"), other = join(dir, "other-core");
      mkdirSync(bin);
      for (const t of ["apparmor_status", "apparmor_parser"]) { writeFileSync(join(bin, t), "#!/bin/sh\nexit 0\n"); chmodSync(join(bin, t), 0o755); }
      const run = (otherThere: boolean): boolean => {
        writeFileSync(dest, "x\n");
        rmSync(other, { force: true });
        if (otherThere) { writeFileSync(other, "#!/bin/sh\n", { mode: 0o755 }); }
        const text = tail.replace("'/etc/apparmor.d/moss-browser'", `'${dest}'`).replace("/opt/moss-code/resources/daemon/moss-core /opt/moss/resources/daemon/moss-core", `${mine} ${other}`);
        const r = spawnSync("bash", ["-c", `CLI='${mine}'\n${text}`], { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
        expect(r.status).toBe(0);
        return existsSync(dest);
      };
      expect(run(true)).toBe(true);   // the other app is installed: the one file stays
      expect(run(false)).toBe(false); // the last package: it goes
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the last app's Windows uninstall and the sandbox's setup", () => {
  const code = codeLines(read("packaging/windows/sandbox-remove.nsh"), ";");
  test("it runs this install's own engine, without a console window, keeps its answer in the home's log and goes on whatever it is", () => {
    expect(code.slice(0, 5)).toEqual(["!macro mossSandboxGone", `nsExec::ExecToStack '"$INSTDIR\\resources\\daemon\\moss-core.exe" sandbox uninstall'`, "Pop $0", "Pop $1",
      '!insertmacro mossHookLog "$INSTDIR: moss-core sandbox uninstall: exit $0: $1"']);
    expect(code.join("\n")).not.toMatch(/\b(Quit|Abort)\b/);
    for (const f of ["installer.nsh", "installer-moss.nsh"]) expect(codeLines(read(`packaging/windows/${f}`), ";")).toContain('!include "${MOSS_NSH_DIR}\\sandbox-remove.nsh"');
  });
  test("what couldn't be removed is said in English and Japanese, with how to remove it; a silent uninstall shows nothing", () => {
    const boxes = code.filter((l) => l.startsWith("MessageBox "));
    expect(boxes).toHaveLength(6);
    for (const b of boxes) expect(b).toEndWith("/SD IDOK");
    expect(boxes.filter((b) => /[ぁ-んァ-ヶ]/.test(b))).toHaveLength(3);
    // The one for a folder that no longer belongs to the administrators: why, the command that gives it back, then the removal.
    expect(code).toContain(`\${ElseIf} $0 == "${UNINSTALL_EXIT.OWNER}"`);
    for (const b of boxes.slice(2, 4)) { expect(b.replaceAll('$\\"', '"')).toContain(giveBackCommand("$3")); expect(b).toContain("$2"); }
    // The one for a sandbox that is still there: what is left, and the command (the home's engine, which stays).
    for (const b of boxes.slice(4)) for (const part of ["moss-sb-", "MOSS Sandbox Reset", "MOSS Sandbox Reap", "$PROGRAMFILES64\\MOSS Sandbox", "$2"]) expect(b).toContain(part);
    expect(code.filter((l) => l.startsWith("StrCpy $2 '") && l.includes('"$PROFILE\\.moss\\bin\\daemon\\moss-core.exe" sandbox uninstall'))).toHaveLength(4);
    // The home's log is named only where it is; else the two folders the files are in.
    expect(code.filter((l) => l === '${If} ${FileExists} "$PROFILE\\.moss\\logs\\installer-hooks.log"')).toHaveLength(2);
    expect(code).toContain('StrCpy $2 "$PROGRAMFILES64\\MOSS Sandbox$\\r$\\n$2\\MOSS Sandbox"');
    for (const b of boxes.slice(0, 2)) expect(b).toContain("$3$\\r$\\n$\\r$\\n$2");
    // The codes are the engine's.
    expect(code).toContain(`\${If} $0 == "${UNINSTALL_EXIT.FILES}"`);
    expect(code).toContain(`\${ElseIf} $0 != "${UNINSTALL_EXIT.GONE}"`);
  });
});

describe("MOSS's Windows installer and Homebrew cask: removing one app leaves the other's engine and login start", () => {
  test("the NSIS installer is per user and carries installer-moss.nsh, whose uninstaller hands login start to MOSS Code while it is installed", () => {
    expect(mossBuilder.nsis.perMachine).toBe(false);
    expect(resolve(ROOT, "apps", "moss", mossBuilder.nsis.include)).toBe(join(ROOT, "packaging", "windows", "installer-moss.nsh"));
    const code = codeLines(read("packaging/windows/installer-moss.nsh"), ";");
    expect(code).toContain("!macro customCheckAppRunning");
    expect(code).toContain('${ElseIf} ${FileExists} "$LOCALAPPDATA\\Programs\\@waifucavemoss-desktop\\MOSS Code.exe"');
    expect(code).toContain('StrCpy $mossCoreOther "$LOCALAPPDATA\\Programs\\@waifucavemoss-desktop\\resources\\daemon\\moss-core.exe"');
    expect(code).toContain(`!insertmacro mossCli "$mossCoreSelf" "${autostartArgs("remove").join(" ")}" "autostart remove"`);
    // The twins differ only in which app is the other one, and in the updater folder each takes away: its own.
    const twin = (f: string, other: RegExp, own: string) => codeLines(read(f), ";").map((l) => l.replace(other, "<other>").replace(own, "<own>-updater"));
    expect(twin("packaging/windows/installer-moss.nsh", /@waifucavemoss-desktop\\(MOSS Code\.exe|resources)/, "@waifucavemoss-moss-updater")).toEqual(
      twin("packaging/windows/installer.nsh", /@waifucavemoss-moss\\(MOSS\.exe|resources)/, "@waifucavemoss-desktop-updater"));
    // The folder names are the package names, as the NSIS installer made them on the Windows runner (CI's install-check proves it).
    expect(windowsInstallFolder("code")).toBe("@waifucavemoss-desktop");
    expect(windowsInstallFolder("moss")).toBe("@waifucavemoss-moss");
    for (const f of ["packaging/windows/installer.nsh", "packaging/windows/installer-moss.nsh"]) expect(codeLines(read(f), ";").join("\n"), f).not.toMatch(/\b(schtasks|systemctl|launchctl)\b/);
  });

  test("the cask's uninstall removes login start only when MOSS Code is not installed, and links no second `moss` command", () => {
    const code = codeLines(read("packaging/moss.rb.tmpl"), "#").join("\n");
    expect(code).toContain('cask "moss" do');
    expect(code).not.toMatch(/^\s*binary /m);
    expect(code).not.toContain("launchctl");
    expect(code).toContain("must_succeed: false");
    expect(code).toContain("sudo:         false");
    expect(code).toContain('quit:   "com.waifucave.moss"');
    expect(shellArgs(code)).toEqual(["sh", "#{appdir}/MOSS.app/Contents/Resources/daemon/moss-core", "#{appdir}/MOSS Code.app", "/Applications/MOSS Code.app"]);
    expect(shellScript(code)).toBe(`[ -x "$1" ] || exit 0; for d in "$2" "$3" "$HOME/Applications/MOSS Code.app"; do [ -d "$d" ] && exit 0; done; exec "$1" ${autostartArgs("remove").join(" ")}`);
    if (process.platform !== "win32") caskGuardRows(code, "MOSS Code");
  });

  test("the cask's zap takes the caches, the preferences and the logs of MOSS, never ~/.moss or the shared login item", () => {
    const code = codeLines(read("packaging/moss.rb.tmpl"), "#").join("\n");
    const zap = code.slice(code.indexOf("zap trash: ["), code.indexOf("]", code.indexOf("zap trash: [")));
    expect([...zap.matchAll(/"([^"]+)"/g)].map((m) => m[1])).toEqual(["~/Library/Caches/@waifucavemoss-moss-updater", "~/Library/Caches/com.waifucave.moss", "~/Library/Caches/com.waifucave.moss.ShipIt", "~/Library/Logs/MOSS", "~/Library/Preferences/com.waifucave.moss.plist"]);
    expect(zap).not.toContain("LaunchAgents");
    expect(zap).not.toContain("~/.moss");
  });
});

describe("the macOS mount helper's build (native/mount/macos)", () => {
  const goMod = "module mossmount/macos\n\ngo 1.25.0\n";
  test("a machine without Go, or with one older than go.mod's, is refused with a plain line; the same or newer builds", () => {
    expect(goProblem(undefined, goMod)).toContain("no `go` is on this machine's PATH");
    expect(goProblem("go version go1.24.9 darwin/arm64", goMod)).toBe("the macOS mount helper needs Go 1.25.0 or newer (native/mount/macos/go.mod); this machine has 1.24.9");
    expect(goProblem("go version go1.25.0 darwin/arm64", goMod)).toBeUndefined();
    expect(goProblem("go version go1.27.0 darwin/arm64", goMod)).toBeUndefined();
    expect(goProblem("go version go1.25 darwin/arm64", goMod)).toBeUndefined();
    expect(goProblem("go version go1.25.0", "module x\n")).toBe("native/mount/macos/go.mod names no Go version");
  });
  test("built as committed: go.sum read-only, the installed toolchain only, cgo on, no local paths", () => {
    expect([...MOUNT_MAC_BUILD]).toEqual(["go", "build", "-mod=readonly", "-trimpath", "-o", "moss-mount", "."]);
    expect(mountMacEnv({ PATH: "/p" })).toEqual({ PATH: "/p", CGO_ENABLED: "1", GOTOOLCHAIN: "local", GOFLAGS: "-mod=readonly" });
  });
});

describe("the Linux screen helper, moss-screen, in the Linux packages (x64; arm64 follows)", () => {
  const code = "/opt/moss-code";
  const exe = (path: string, mode = "-rwxr-xr-x") => `${mode} root/root 100 2026-11-05 12:00 .${path}`;
  const plain = (path: string, mode = "-rw-r--r--") => `${mode} root/root 100 2026-11-05 12:00 .${path}`;
  const scripts = `CLI='${AFTER_INSTALL_MARK}'\napparmor_parser --replace x`;
  const HOST = "/opt/moss/resources/host/moss-host";
  const base = (app: "code" | "moss") => requiredFiles(app).map((f) => (f === HOST ? `h${exe(f).slice(1)} link to ./opt/moss/moss-app` : executablesOf(app).includes(f) ? exe(f) : plain(f)));
  const screen = (app: "code" | "moss") => { const root = app === "code" ? code : "/opt/moss"; return [exe(`${root}/resources/daemon/moss-screen`), plain(`${root}/resources/daemon/moss-screen-THIRD-PARTY-NOTICES.txt`)]; };
  const check = (listing: string[], app: "code" | "moss", arch?: "x64" | "arm64") => (buildPackages.checkPackage as (...a: unknown[]) => string[])("deb", listing.join("\n"), scripts.replace(code, app === "code" ? code : "/opt/moss"), app, arch);

  test("a Linux x64 package must hold resources/daemon/moss-screen, rwxr-xr-x and root's, and its notices; an arm64 package is good without it", () => {
    for (const app of ["code", "moss"] as const) {
      const missing = [`deb: /opt/${app === "code" ? "moss-code" : "moss"}/resources/daemon/moss-screen is missing`, `deb: /opt/${app === "code" ? "moss-code" : "moss"}/resources/daemon/moss-screen-THIRD-PARTY-NOTICES.txt is missing`];
      expect(check([...base(app), ...screen(app)], app, "x64"), `${app} x64 with it`).toEqual([]);
      expect(check(base(app), app, "x64"), `${app} x64 without it`).toEqual(missing);
      expect(check(base(app), app, "arm64"), `${app} arm64 without it`).toEqual([]);
      expect(check(base(app), app), `${app} no architecture named`).toEqual([]);
    }
  });

  test("its mode is the daemon's rule: rwxr-xr-x and root's; the notices are a plain rw-r--r-- file", () => {
    const [bin, notes] = screen("code");
    const path = `${code}/resources/daemon/moss-screen`;
    expect(check([...base("code"), bin!.replace("-rwxr-xr-x", "-rwxrwxr-x"), notes!], "code", "x64")).toEqual([`deb: ${path} is -rwxrwxr-x root/root, not -rwxr-xr-x root/root`]);
    expect(check([...base("code"), bin!.replace("-rwxr-xr-x root/root", "-rwxr-xr-x builder/builder"), notes!], "code", "x64")).toEqual([`deb: ${path} is -rwxr-xr-x builder/builder, not -rwxr-xr-x root/root`]);
    expect(check([...base("code"), bin!, notes!.replace("-rw-r--r-- root/root", "-rwxr-xr-x root/root")], "code", "x64")).toEqual([`deb: ${path}-THIRD-PARTY-NOTICES.txt is -rwxr-xr-x root/root, not -rw-r--r-- root/root`] );
  });

  test("no libopenh264 or libva file is in a package (the system's own are opened at run time)", () => {
    const all = [...base("code"), ...screen("code")];
    expect(check(all, "code", "x64")).toEqual([]);
    for (const lib of ["libopenh264.so.7", "libopenh264.so", "libva.so.2", "libva-drm.so.2", "libva-x11.so.2"]) {
      expect(check([...all, plain(`${code}/resources/daemon/${lib}`)], "code", "x64"), lib).toEqual([`deb: ${code}/resources/daemon/${lib} is a library the system provides (libopenh264, libva): a package never carries it`]);
    }
    // A name that only begins alike is not one of them.
    expect(check([...all, plain(`${code}/libvulkan.so.1`), plain(`${code}/libvpx.so.9`)], "code", "x64")).toEqual([]);
  });

  test("the Linux build runs cargo for moss-screen with the path remaps and places it beside the daemon", async () => {
    expect(buildPackages.SCREEN_LINUX_BUILD.join(" ")).toBe("cargo build --release --locked --manifest-path native/screen/linux/Cargo.toml --bin moss-screen");
    expect(buildPackages.SCREEN_LINUX_OUTPUT).toBe("native/screen/linux/target/release/moss-screen");
    const lines: string[] = [];
    const log = console.log;
    console.log = (...a: unknown[]) => { lines.push(a.join(" ")); };
    try {
      expect(await buildPackages.main(["--dry-run", "--arch", "x64"], ROOT)).toBe(0);
      const x64 = lines.splice(0);
      expect(x64.some((l) => l.includes("the screen helper") && l.includes(buildPackages.SCREEN_LINUX_BUILD.join(" ")))).toBe(true);
      expect(await buildPackages.main(["--dry-run", "--arch", "arm64"], ROOT)).toBe(0);
      // The dry run did print its steps (so an empty output cannot pass), the link build among them, and none names the helper.
      expect(lines.length).toBeGreaterThan(0);
      expect(lines.some((l) => l.includes(LINK_BUILD.join(" ")))).toBe(true);
      expect(lines.some((l) => l.includes("moss-screen"))).toBe(false);
    } finally { console.log = log; }
    // The same privacy scrub as the other Rust builds: the checkout, the home and the cargo home are remapped (the build sets it process-wide).
    const env = buildPackages.linkBuildEnv({ HOME: "/home/runner" }, "/work/moss", "linux");
    expect(env.CARGO_ENCODED_RUSTFLAGS).toContain("--remap-path-prefix=/work/moss=/moss");
    expect(env.CARGO_ENCODED_RUSTFLAGS).toContain("--remap-path-prefix=/home/runner=/home");
    // Beside the daemon: x64 stages the helper 0755 and its notices 0644 under their package names; arm64 stages neither.
    expect(buildPackages.stagedScreenFiles("x64")).toEqual([
      { from: "native/screen/linux/target/release/moss-screen", to: "moss-screen", mode: 0o755 },
      { from: "native/screen/linux/THIRD-PARTY-NOTICES.txt", to: "moss-screen-THIRD-PARTY-NOTICES.txt", mode: 0o644 },
    ]);
    expect(buildPackages.stagedScreenFiles("arm64")).toEqual([]);
  });

  test("the unpacked tree both the AppImage and the packages are made from is checked the same way", () => {
    const fs = (files: Record<string, number>) => ({ exists: (p: string) => p in files, modeOf: (p: string) => files[p]! });
    const dir = "/out/linux-unpacked/resources/daemon";
    const good = { [`${dir}/moss-screen`]: 0o755, [`${dir}/moss-screen-THIRD-PARTY-NOTICES.txt`]: 0o644 };
    expect(buildPackages.unpackedScreenProblems("/out/linux-unpacked/resources", "x64", fs(good))).toEqual([]);
    expect(buildPackages.unpackedScreenProblems("/out/linux-unpacked/resources", "x64", fs({}))).toEqual([`${dir}/moss-screen is missing`, `${dir}/moss-screen-THIRD-PARTY-NOTICES.txt is missing`]);
    expect(buildPackages.unpackedScreenProblems("/out/linux-unpacked/resources", "x64", fs({ ...good, [`${dir}/moss-screen`]: 0o644 }))).toEqual([`${dir}/moss-screen is 644, not 755`]);
    expect(buildPackages.unpackedScreenProblems("/out/linux-arm64-unpacked/resources", "arm64", fs({}))).toEqual([]);
  });

  describe("its desktop entry, com.waifucave.moss.screen.desktop (the portal's dialog names MOSS Screen from it)", () => {
    /** The entry's part of the two scripts, run against a throwaway tree standing in for /opt and /usr/share/applications. */
    const world = (): { dir: string; entry: string; helper: (app: string) => string; install: (app: string) => number; remove: (app: string) => number } => {
      const dir = mkdtempSync(join(tmpdir(), "moss-screen-entry-"));
      mkdirSync(join(dir, "applications"), { recursive: true });
      const place = (text: string): string => text.replaceAll("/usr/share/applications", join(dir, "applications")).replaceAll("/opt/", `${dir}/opt/`);
      const installBlock = readLinux("packaging/linux/after-install.sh", "# The screen helper's desktop entry", "if hash update-desktop-database");
      const removeBlock = readLinux("packaging/linux/after-remove.sh", "# The screen helper's desktop entry", undefined);
      const helper = (app: string): string => join(dir, "opt", app, "resources", "daemon", "moss-screen");
      return {
        dir, entry: join(dir, "applications", "com.waifucave.moss.screen.desktop"), helper,
        // An install writes it for the app named (the product name macro rendered as that app); an app without the helper (arm64) writes nothing.
        install: (app) => spawnSync("bash", ["-c", place(installBlock.replaceAll("moss-code", app))], { encoding: "utf8" }).status ?? 1,
        remove: (app) => spawnSync("bash", ["-c", `CLI='${dir}/opt/${app}/resources/daemon/moss-core'\n${place(removeBlock)}`], { encoding: "utf8" }).status ?? 1,
      };
    };
    const put = (path: string): void => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, "#!/bin/sh\n", { mode: 0o755 }); };
    const entryFor = (helper: string): string => `[Desktop Entry]\nType=Application\nName=MOSS Screen\nExec=${helper}\nNoDisplay=true\n`;

    test("an install writes a hidden entry named MOSS Screen whose Exec is the installed helper; an install without the helper (arm64) writes none", () => {
      if (process.platform === "win32") return;
      const w = world();
      try {
        expect(w.install("moss-code")).toBe(0);
        expect(existsSync(w.entry)).toBe(false);
        put(w.helper("moss-code"));
        expect(w.install("moss-code")).toBe(0);
        expect(readFileSync(w.entry, "utf8")).toBe(entryFor(w.helper("moss-code")));
        expect(readFileSync(w.entry, "utf8")).toContain("NoDisplay=true\n");
        expect(statSync(w.entry).mode & 0o777).toBe(0o644);
        expect(readdirSync(join(w.dir, "applications"))).toEqual(["com.waifucave.moss.screen.desktop"]);
      } finally { rmSync(w.dir, { recursive: true, force: true }); }
    });

    test("with both apps installed one file serves both; removing one points it at the other's helper, removing the last removes it", () => {
      if (process.platform === "win32") return;
      const w = world();
      try {
        put(w.helper("moss-code")); put(w.helper("moss"));
        put(join(w.dir, "opt", "moss-code", "resources", "daemon", "moss-core")); put(join(w.dir, "opt", "moss", "resources", "daemon", "moss-core"));
        expect(w.install("moss-code")).toBe(0);
        expect(w.install("moss")).toBe(0);
        expect(readFileSync(w.entry, "utf8")).toBe(entryFor(w.helper("moss")));
        // MOSS removed: its files are gone, the entry names MOSS Code's helper.
        rmSync(join(w.dir, "opt", "moss"), { recursive: true });
        expect(w.remove("moss")).toBe(0);
        expect(readFileSync(w.entry, "utf8")).toBe(entryFor(w.helper("moss-code")));
        // The last one removed: no entry is left.
        rmSync(join(w.dir, "opt", "moss-code"), { recursive: true });
        expect(w.remove("moss-code")).toBe(0);
        expect(existsSync(w.entry)).toBe(false);
      } finally { rmSync(w.dir, { recursive: true, force: true }); }
    });

    test("neither package lists the entry among its own files (a file in two debs would stop the second installing)", () => {
      for (const b of [builder, mossBuilder]) expect(JSON.stringify(b)).not.toContain("com.waifucave.moss.screen");
    });
  });

  test("both apps' daemon filters carry the helper and its notices by name (the pin above holds the whole list)", () => {
    for (const b of [builder, Bun.YAML.parse(read("apps/moss/electron-builder.yml")) as Record<string, any>]) {
      expect(b.extraResources[0].filter).toContain("moss-screen");
      expect(b.extraResources[0].filter).toContain("moss-screen-THIRD-PARTY-NOTICES.txt");
    }
  });
});

describe("the Windows screen helper, moss-screen.exe, in the Windows release (x64)", () => {
  const mossBuilder = Bun.YAML.parse(read("apps/moss/electron-builder.yml")) as Record<string, any>;
  const release = read("scripts/release/build.ts");

  test("it is built with cargo from native/screen/windows, locked, its own bin only, and staged with its notices under their package names", () => {
    expect(buildPackages.SCREEN_WIN_BUILD.join(" ")).toBe("cargo build --release --locked --manifest-path native/screen/windows/Cargo.toml --bin moss-screen");
    expect(buildPackages.SCREEN_WIN_OUTPUT).toBe("native/screen/windows/target/release/moss-screen.exe");
    expect(buildPackages.stagedWinScreenFiles()).toEqual([
      { from: "native/screen/windows/target/release/moss-screen.exe", to: "moss-screen.exe" },
      { from: "native/screen/windows/THIRD-PARTY-NOTICES.txt", to: "moss-screen-THIRD-PARTY-NOTICES.txt" },
    ]);
    expect(existsSync(join(ROOT, "native/screen/windows/THIRD-PARTY-NOTICES.txt"))).toBe(true);
    expect(existsSync(join(ROOT, "native/screen/windows/Cargo.lock"))).toBe(true);
  });

  test("its file name is the one the engine looks for beside itself", () => {
    expect(buildPackages.SCREEN_WIN_FILE).toBe(screenBinaryName("win32"));
  });

  test("the release build runs the build under the path scrub and the static C runtime, and stages both files beside moss-core.exe", () => {
    expect(release).toContain('must("the screen helper (moss-screen.exe)", SCREEN_WIN_BUILD, root, linkBuildEnv(process.env, root));');
    expect(release).toContain("for (const f of stagedWinScreenFiles()) copyFileSync(join(root, ...f.from.split(\"/\")), join(staged, f.to));");
    const env = buildPackages.linkBuildEnv({ HOME: "C:\\Users\\x" }, "C:\\repo", "win32").CARGO_ENCODED_RUSTFLAGS!.split("\x1f");
    expect(env).toContain("-Ctarget-feature=+crt-static");
  });

  test("the publisher's signature is checked on it with the other Windows programs", () => {
    expect(release).toContain('["moss-screen.exe", join(unpacked, "resources", "daemon", "moss-screen.exe")],');
  });

  test("both apps' daemon filters carry it (the notices' name is already there for Linux)", () => {
    for (const b of [builder, mossBuilder]) {
      expect(b.extraResources[0].filter).toContain("moss-screen.exe");
      expect(b.extraResources[0].filter).toContain("moss-screen-THIRD-PARTY-NOTICES.txt");
    }
  });

  test("ci.yml: the installers job builds with its crate cached, finds it beside the engine in both apps, and prints the line; no C++ runtime import", () => {
    const ci = read(".github/workflows/ci.yml");
    expect(ci).toContain("native/screen/windows -> target");
    expect(ci).toContain('test -f "$d/moss-screen.exe" || { echo "::error::no moss-screen.exe in $d"; exit 1; }');
    expect(ci).toContain('test -f "$d/moss-screen-THIRD-PARTY-NOTICES.txt"');
    expect(ci).toContain("[screen] installed $d/moss-screen.exe");
    for (const f of [".github/workflows/release.yml", ".github/workflows/ci.yml"]) {
      expect(read(f).split("\n").find((l) => l.includes("scripts/release/win-imports.ts"))).toContain('"$d/moss-screen.exe"');
    }
  });
});
