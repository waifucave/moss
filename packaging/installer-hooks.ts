// What MOSS's installers do with the daemon's login start (spec §3.1, plan §4 M1). Lane C's command (C-M1)
// writes and removes the launchd agent, the systemd user unit and the Task Scheduler task, each running
// `moss-core supervise`; an installer calls that command, never launchctl, systemctl or schtasks itself. Both Homebrew
// casks call it only when the other MOSS app is not installed (the login item is shared).
// This file is the one place that names the command, and `packaging.test.ts` checks every installer's hook against it.
//
// Who turns login start ON: the app, at its first launch (spec §3.1: "On first launch the app installs the matching
// moss-core and its login item"), on every OS. An installer can't do it everywhere: a deb or rpm script runs as
// root, outside the user's systemd session, and a dmg has no script at all. So the installers only turn it OFF, on
// an uninstall that is not an upgrade, from the installed binary, as the user. The deb and rpm can't reach a user's
// unit either; there the unit itself must stay inert once its binary is gone (a question for lane C).

/** The daemon's login-start command, lane C's: `moss-core autostart enable|disable|remove|start|status`. `disable`
 *  only turns the login trigger off, keeping the definitions and the running daemon; `remove`, an uninstaller's,
 *  stops the daemon and deletes them all, and is idempotent. */
export const AUTOSTART_SUBCOMMAND = "autostart";
export type AutostartAction = "enable" | "disable" | "remove" | "status";

/** The macOS login item's label (lane C's `loginLabel`), which the zap list names. */
export const LAUNCHD_LABEL = "com.waifucave.moss.core";

/** The arguments that run it. */
export function autostartArgs(action: AutostartAction): string[] {
  return [AUTOSTART_SUBCOMMAND, action];
}

export type Installer = "homebrew" | "dmg" | "nsis" | "winget" | "deb" | "rpm" | "appimage";

/** Where each installer leaves the daemon binary, as its own script spells it. */
export const INSTALLED_DAEMON: Readonly<Record<Installer, string>> = {
  homebrew: "#{appdir}/MOSS Code.app/Contents/Resources/daemon/moss-core",
  dmg: "/Applications/MOSS Code.app/Contents/Resources/daemon/moss-core",
  nsis: "$INSTDIR\\resources\\daemon\\moss-core.exe",
  winget: "$INSTDIR\\resources\\daemon\\moss-core.exe", // winget runs the NSIS installer
  deb: "/opt/moss-code/resources/daemon/moss-core",
  rpm: "/opt/moss-code/resources/daemon/moss-core",
  appimage: "(inside the AppImage; the app copies it out, spec §3.1)",
};

export interface InstallerHook {
  /** What the installer runs on install, if anything. */
  readonly onInstall: AutostartAction | null;
  /** What it runs on an uninstall that is not an upgrade. */
  readonly onUninstall: AutostartAction | null;
  /** Where the hook lives. */
  readonly file: string | null;
  readonly why: string;
}

export const INSTALLER_HOOKS: Readonly<Record<Installer, InstallerHook>> = {
  homebrew: { onInstall: null, onUninstall: "remove", file: "packaging/moss-code.rb.tmpl", why: "the cask's uninstall runs as the user, before the app's files are removed, and goes on when the app is already gone" },
  dmg: { onInstall: null, onUninstall: null, file: null, why: "a dmg has no scripts: the app turns login start on at first launch, and Homebrew's uninstall (or the app's own) turns it off" },
  nsis: { onInstall: null, onUninstall: "remove", file: "packaging/windows/installer.nsh", why: "a per-user installer runs as the user; an upgrade runs the old uninstaller with --updated, which keeps login start; the last app's uninstall also takes away what the sandbox's setup made (`moss-core sandbox uninstall`, sandbox-remove.nsh)" },
  winget: { onInstall: null, onUninstall: null, file: null, why: "winget runs the NSIS installer and its uninstaller, which carry the hooks" },
  deb: { onInstall: null, onUninstall: null, file: "packaging/linux/after-remove.sh", why: "maintainer scripts run as root, outside every user's systemd session, so they can't reach a user unit" },
  rpm: { onInstall: null, onUninstall: null, file: "packaging/linux/after-remove.sh", why: "as for the deb" },
  appimage: { onInstall: null, onUninstall: null, file: null, why: "an AppImage has no installer: the app copies the daemon out and turns login start on (spec §3.1)" },
};
