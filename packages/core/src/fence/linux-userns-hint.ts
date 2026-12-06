// Why bubblewrap can't make its namespaces on a stock Ubuntu, in words a person can act on (lane MQ, mq-15). Ubuntu 24.04 and later
// restrict unprivileged user namespaces (`kernel.apparmor_restrict_unprivileged_userns=1`): a namespace is made, but with no
// capabilities, so bubblewrap fails at its loopback ("RTM_NEWADDR: Operation not permitted"). The deb and rpm install an AppArmor
// profile for /usr/bin/bwrap that fixes it (packaging/linux/after-install.sh), where no other profile attaches to that path; an
// AppImage has no install step and can't. The refusal says this only when the restriction is on and no profile attaches, and
// names the .deb only where the engine knows it came from an AppImage.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { readInstallMarker } from "../update/install-marker";

export const USERNS_SYSCTL = "/proc/sys/kernel/apparmor_restrict_unprivileged_userns";
export const APPARMOR_DIR = "/etc/apparmor.d";
// The site serves /docs/<slug>/ (services/site/src/docs.ts, wrangler.jsonc: custom domain moss.waifucave.com); the page is content/docs/security.md.
export const USERNS_DOCS = "https://moss.waifucave.com/docs/security/";

/** A line that opens a profile attached to a path ending in `bwrap`: named or not, indented or not, a quoted path, a glob
 *  (`/{,usr/}bin/bwrap`), a variable (`@{bin}/bwrap`). The same text as `BWRAP_ATTACH_RE` in packaging/linux/after-install.sh;
 *  a rule inside a profile (`/usr/bin/bwrap ix,`) ends in more than flags and a brace, so it does not match. */
export const BWRAP_ATTACH = /^[ \t]*(?:profile[ \t]+(?:"[^"]*"|\S+)[ \t]+)?"?[^\s#"]*bwrap"?[ \t]*(?:flags=\([^)]*\))?[ \t]*\{?[ \t]*$/m;

/** Whether the kernel restricts unprivileged user namespaces through AppArmor (the sysctl reads 1). */
export function userNamespacesRestricted(sysctl: string = USERNS_SYSCTL): boolean {
  try { return readFileSync(sysctl, "utf8").trim() === "1"; } catch { return false; }
}

/** Whether a profile (other than a backup file) in the folder opens for a path ending in `bwrap`. Top-level files only: those are
 *  the ones AppArmor loads at boot. */
export function profileAttachesToBwrap(dir: string = APPARMOR_DIR): boolean {
  let names: string[];
  try { names = readdirSync(dir); } catch { return false; }
  for (const name of names) {
    if (/(\.dpkg-.*|\.new|~|\.save|\.rpmnew|\.rpmsave|\.orig|\.bak)$/.test(name)) continue;
    const file = join(dir, name);
    try {
      if (!statSync(file).isFile()) continue;
      if (BWRAP_ATTACH.test(readFileSync(file, "utf8"))) return true;
    } catch { /* unreadable: not counted */ }
  }
  return false;
}

/** Whether this engine's own install is an AppImage's: the app's marker beside or in the home says `app` (on Linux, outside an AppImage
 *  the app writes `package`, update/install-marker.ts), or the app started it with APPIMAGE in the environment. */
export function runsFromAppImage(mossHome: string, env: NodeJS.ProcessEnv = process.env, bin: string = process.execPath): boolean {
  if (typeof env.APPIMAGE === "string" && env.APPIMAGE !== "") return true;
  return readInstallMarker(mossHome, bin)?.kind === "app";
}

export interface UsernsRefusalInput {
  /** What bubblewrap itself said. */
  readonly said: string;
  readonly mossHome: string;
  readonly restricted?: boolean;
  readonly attached?: boolean;
  readonly appImage?: boolean;
}

/** The refusal's reason for a bubblewrap that can't make its namespaces: the plain cause where Ubuntu's restriction is on and nothing
 *  attaches a profile to bwrap, else bubblewrap's own words. */
export function usernsRefusal(i: UsernsRefusalInput): string {
  const restricted = i.restricted ?? userNamespacesRestricted();
  if (!restricted || (i.attached ?? profileAttachesToBwrap())) return `bubblewrap can't make its namespaces here (${i.said})`;
  const head = "Your bots' commands can't run here: Ubuntu restricts the user namespaces MOSS's sandbox needs (kernel.apparmor_restrict_unprivileged_userns)";
  const appImage = i.appImage ?? runsFromAppImage(i.mossHome);
  const body = appImage
    ? `, and the AppImage can't install the AppArmor profile that allows them. Install MOSS from the .deb package, which adds that profile, restricted as Ubuntu's own is.`
    : `, and no AppArmor profile allows them for bubblewrap. What to do about it: ${USERNS_DOCS}`;
  return `${head}${body}${appImage ? ` More: ${USERNS_DOCS}` : ""} (bubblewrap said: ${i.said})`;
}

