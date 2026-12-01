// Windows: a write root never holds a credential name (lane PW, the fully automatic level). At that level the user's
// home is written out entry by entry (`sandboxSettingsOf`: the MOSS home sits inside it), so `~\.cargo`, `~\.config`
// and the like became roots, and srt-win refuses the whole command when a write grant would be inherited by a path it
// excludes, by name, existing or not (`~\.cargo\credentials`). So a root that holds one of the credential names is
// written out by its entries in turn, down to the name, and the name itself is never a root: an ordinary command runs,
// and every credential name stays outside every root (a write there, to an existing file or a new one, is refused by
// the grant's absence; reads are the profile grant's exclusions and the per-exec read denies, as before).
import { lstatSync, readdirSync } from "node:fs";
import { win32 } from "node:path";
import { autoRunEntries, CODING_AGENT_SIGN_INS, secretReadPlaces, type RunLaterExtras } from "../contracts/fence";

/** srt-win's own protected paths (`profile_plan.rs` `BUILT_IN` at the pinned v0.0.81, c40cf14), relative to the
 *  profile: never granted, and a write grant above one is refused whether it exists or not. Its Local and Roaming bases
 *  are under `AppData`. A `*` is one name's wildcard. Kept in step with `SRT_WIN_COMMIT` (a new pin reads them again). */
export const SRT_WIN_PROTECTED: readonly string[] = [
  ".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker", ".terraform.d", ".wrangler", ".vercel", ".netlify",
  ".claude", ".config\\gcloud", ".config\\gh", ".config\\configstore", ".config\\git\\credentials",
  "AppData\\Roaming\\gcloud", "AppData\\Roaming\\GitHub CLI", "AppData\\Roaming\\gnupg",
  "AppData\\Roaming\\com.vercel.cli", "AppData\\Roaming\\netlify", "AppData\\Roaming\\xdg.config",
  "AppData\\Roaming\\terraform.d", "AppData\\Roaming\\terraform.rc", "AppData\\Local\\heroku",
  "AppData\\Local\\github-copilot", ".config\\github-copilot", ".config\\doctl", "AppData\\Roaming\\doctl",
  ".config\\op", ".config\\hub", ".gem\\credentials", ".pulumi\\credentials.json",
  "AppData\\Roaming\\postgresql\\pgpass.conf", ".pgpass", "AppData\\Roaming\\Composer\\auth.json",
  ".composer\\auth.json", ".fly\\config.yml", ".databrickscfg", ".boto", ".s3cfg", "AppData\\Roaming\\s3cmd.ini",
  ".kaggle", ".snowsql", ".oci", ".bluemix", ".ibmcloud", ".railway", ".supabase",
  "AppData\\Local\\.IdentityService", "AppData\\Local\\MicrosoftCredentialProvider", ".git-credentials", ".netrc",
  "_netrc", ".pypirc", ".vault-token", ".terraformrc", ".cargo\\credentials", ".cargo\\credentials.toml",
  ".gradle\\enterprise\\keys.properties", ".gradle\\develocity\\keys.properties", "NTUSER.DAT*", "ntuser.ini",
  "ntuser.pol", "AppData\\Local\\Microsoft\\Windows\\UsrClass.dat*", "AppData\\Local\\Google\\Chrome\\User Data",
  "AppData\\Local\\Microsoft\\Edge\\User Data", "AppData\\Local\\BraveSoftware\\Brave-Browser\\User Data",
  "AppData\\Roaming\\Mozilla\\Firefox", "AppData\\Local\\Mozilla\\Firefox",
  "AppData\\Local\\Google\\Chrome Beta\\User Data", "AppData\\Local\\Google\\Chrome Dev\\User Data",
  "AppData\\Local\\Google\\Chrome SxS\\User Data", "AppData\\Local\\Chromium\\User Data",
  "AppData\\Local\\Microsoft\\Edge Beta\\User Data", "AppData\\Local\\Microsoft\\Edge Dev\\User Data",
  "AppData\\Local\\Microsoft\\Edge SxS\\User Data", "AppData\\Local\\BraveSoftware\\Brave-Browser-Beta\\User Data",
  "AppData\\Local\\BraveSoftware\\Brave-Browser-Nightly\\User Data", "AppData\\Local\\Vivaldi\\User Data",
  "AppData\\Local\\Yandex\\YandexBrowser\\User Data", "AppData\\Roaming\\Opera Software",
  "AppData\\Local\\Opera Software", "AppData\\Roaming\\Mozilla\\SeaMonkey", "AppData\\Roaming\\Thunderbird",
  "AppData\\Local\\Thunderbird", "AppData\\Local\\*\\EBWebView", "AppData\\Local\\Microsoft\\*\\EBWebView",
  "AppData\\Roaming\\1Password", "AppData\\Local\\1Password", "AppData\\Roaming\\Bitwarden",
  "AppData\\Roaming\\Bitwarden CLI", "AppData\\Roaming\\KeePass", "AppData\\Roaming\\KeePassXC",
  "AppData\\Roaming\\Microsoft\\Credentials", "AppData\\Roaming\\Microsoft\\Protect",
  "AppData\\Roaming\\Microsoft\\Vault", "AppData\\Roaming\\Microsoft\\Crypto",
  "AppData\\Roaming\\Microsoft\\SystemCertificates", "AppData\\Local\\Microsoft\\Credentials",
  "AppData\\Local\\Microsoft\\Protect", "AppData\\Local\\Microsoft\\Vault", "AppData\\Local\\Microsoft\\Crypto",
  "AppData\\Local\\Microsoft\\SystemCertificates", "AppData\\Local\\Microsoft\\IdentityCache",
  "AppData\\Local\\Microsoft\\TokenBroker", "AppData\\Local\\Microsoft\\OneAuth",
  "AppData\\Local\\Microsoft\\Windows\\INetCookies", "AppData\\Local\\Microsoft\\Windows\\INetCache",
  "AppData\\Local\\Microsoft\\Windows\\WebCache", "AppData\\Local\\Packages", "AppData\\Local\\sandbox-runtime",
];

/** Every name no write root may hold or be under, as paths: srt-win's own list, the secret places on Windows
 *  (`CREDENTIAL_FILES` among them), the coding agents' sign-in files, and `extra` (the fence's profile exclusions,
 *  which srt-win keeps recorded once granted: `profileExcludeCandidates`). */
export function credentialPlaces(home: string, extra: readonly string[] = []): string[] {
  return [
    ...SRT_WIN_PROTECTED.map((rel) => win32.join(home, rel)),
    ...secretReadPlaces("windows", home).map((p) => p.path),
    ...CODING_AGENT_SIGN_INS.map((rel) => win32.join(home, ...rel.split("/"))),
    ...extra,
  ];
}

/** The run-later FOLDERS on Windows (`autoRunEntries`' folder entries: `.config\git`, `.config\fish`, `.config\nvim`, the
 *  shells' `.bashrc.d`, `.vim`, `bin`, `.local\bin`, `.cargo\bin`, the PowerShell profiles' folders in Documents, …,
 *  and the person's own from `extras`: git's hooks and templates folders): never a write root, nor inside one (the
 *  security reviewer's should-fix a on the fully automatic level). A persistent root's grant is inherited by
 *  everything in it, so one that held a run-later folder let a process plant what runs later there, guarded only by
 *  its command's per-command denies (lifted when the command ends): a root that holds one stays whole, and its grant
 *  carries a standing deny on it (`standingDenies`). */
export function runLaterFolders(home: string, extras: RunLaterExtras = {}): string[] {
  return autoRunEntries("windows", home, extras).filter((e) => !e.file).map((e) => e.path);
}

/** The run-later folders that EXIST strictly under one of `roots`, as plain folders reached through no link: the
 *  persistent grant's own write denies (`sessionGrantInput`'s `denyWrite`, stamped for the sandbox group and kept with
 *  the root until it is forgotten). One that doesn't exist yet, or is a link, is left to the per-command deny by name
 *  and the put-away after the run. */
export function standingDenies(roots: readonly string[], later: readonly string[], lstat: RootLstat = realLstat): string[] {
  const out: string[] = [];
  const under = (p: string, r: string) => { const a = segs(p), b = segs(r); return a.length > b.length && b.every((n, i) => a[i] === n); };
  for (const f of later) {
    if (!roots.some((r) => under(f, r))) continue;
    let st: { isSymbolicLink(): boolean; isDirectory?(): boolean } | undefined;
    try { st = lstat(f); } catch { continue; }
    if (st === undefined || st.isSymbolicLink() || st.isDirectory?.() === false || !noLinkOnTheWay(f, lstat)) continue;
    if (!out.some((x) => x.toLowerCase() === f.toLowerCase())) out.push(f);
  }
  return out;
}

export interface CredentialRootsOptions {
  /** A folder's entries with whether each is a plain folder, file or link (tests pass a fake). */
  list?: (dir: string) => readonly { name: string; kind: "folder" | "file" | "link" | "other" }[] | undefined;
}

/** `lstat` of one path: undefined when nothing is there; any other failure throws. */
export type RootLstat = (path: string) => { isSymbolicLink(): boolean } | undefined;
export const realLstat: RootLstat = (path) => {
  try { return lstatSync(path); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw e; }
};

/** Whether `path` and every folder holding it, up to its volume's root, is no link (`lstat`: a junction or a symbolic
 *  link reads as one): a write root is never a link nor reached through one (the security reviewer's should-fix b: a
 *  junction the person made at the home's top, pointing at `.ssh`, must never become a root, nor anything through a
 *  linked folder). A part that isn't there yet is no link (the grant makes no folder; the caller's own are made
 *  before it, under the MOSS home); a part that can't be read fails closed. */
export function noLinkOnTheWay(path: string, lstat: RootLstat = realLstat): boolean {
  let at = win32.normalize(path).replace(/[\\/]+$/, "");
  for (let i = 0; i < 128; i++) {
    const up = win32.dirname(at);
    if (up === at) return true; // the volume's root itself
    try { if (lstat(at)?.isSymbolicLink() === true) return false; } catch { return false; }
    at = up;
  }
  return false;
}

export const realList = (dir: string): { name: string; kind: "folder" | "file" | "link" | "other" }[] | undefined => {
  try {
    return readdirSync(dir).map((name) => {
      try { const s = lstatSync(win32.join(dir, name)); return { name, kind: s.isSymbolicLink() ? "link" as const : s.isDirectory() ? "folder" as const : s.isFile() ? "file" as const : "other" as const }; } catch { return { name, kind: "other" as const }; }
    });
  } catch { return undefined; }
};

const segs = (p: string) => win32.normalize(p).replace(/[\\/]+$/, "").toLowerCase().split(/[\\/]+/).filter((x) => x !== "");
/** One name against a place's name (`*` any run of characters). */
const nameMatches = (name: string, pat: string) => (pat.includes("*") ? new RegExp(`^${pat.split("*").map((x) => x.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`).test(name) : name === pat);
/** Whether `p` is `place` or inside it, the place's names possibly with a `*`. */
const within = (p: string, place: string): boolean => {
  const a = segs(p), b = segs(place);
  return a.length >= b.length && b.every((n, i) => nameMatches(a[i]!, n));
};
/** Whether `root` is strictly above `place` (it would hold it). */
const above = (root: string, place: string): boolean => {
  const a = segs(root), b = segs(place);
  return a.length < b.length && a.every((n, i) => nameMatches(n, b[i]!));
};

/** `roots` with every root that holds a credential name written out by its FOLDERS (down to the name; a file, a link
 *  or an entry that can't be read is left out), and every root at or inside a credential name dropped. Roots that hold
 *  none are kept as they are. */
export function withoutCredentialHolders(roots: readonly string[], places: readonly string[], o: CredentialRootsOptions = {}): string[] {
  const list = o.list ?? realList;
  const out: string[] = [];
  const visit = (r: string, depth: number): void => {
    if (places.some((c) => within(r, c))) return; // a credential name, or inside one
    const held = places.filter((c) => above(r, c));
    if (held.length === 0) { out.push(r); return; }
    if (depth > 16) return;
    const entries = list(r);
    if (entries === undefined) return; // can't be read: not a root (fails closed: nothing granted there)
    for (const e of entries) {
      if (e.kind === "link" || e.kind === "other") continue;
      const p = win32.join(r, e.name);
      // Folder roots only (the Windows reviewer's ruling 2): a holder's own files are never roots.
      if (e.kind === "file") continue;
      visit(p, depth + 1);
    }
  };
  for (const r of roots) visit(r, 0);
  return out;
}

/** Most write roots one command gets on Windows (the Windows reviewer's ruling 2). Each root is a persistent grant
 *  with its own capability SID, which joins the child token's restricting SIDs, and its grant walks the root's tree at
 *  every command: an ordinary home at fully automatic draws about 20 (19 to 21 on the runner, the session's own folders
 *  included), so 64 leaves three times that, far under what a token carries (Windows refuses a token past about a
 *  thousand groups and SIDs), and past it the roots are a holder written out too finely, not more work. */
export const WIN_ROOTS_MAX = 64;

/** The roots past `WIN_ROOTS_MAX`, the least needed first: the session's own folders (under `keep`) stay, then the
 *  others in the order given; what is left out is returned for the command's note. */
export function capRoots(roots: readonly string[], keep: readonly string[], max = WIN_ROOTS_MAX): { roots: string[]; dropped: string[] } {
  const own = roots.filter((r) => keep.some((k) => within(r, k)));
  const rest = roots.filter((r) => !own.includes(r));
  const room = Math.max(0, max - own.length);
  const left = new Set(rest.slice(room));
  return { roots: roots.filter((r) => !left.has(r)), dropped: [...left] };
}

/** The command's note when roots were left out past the cap. */
export function droppedRootsNoteWin(dropped: readonly string[], home: string): string | null {
  if (dropped.length === 0) return null;
  const named = dropped.slice(0, 5).map((d) => (d.toLowerCase().startsWith(`${home.toLowerCase()}\\`) ? `~\\${d.slice(home.length + 1)}` : d)).join(", ");
  return `moss: ${dropped.length} folder(s) weren't writable for this command (more than ${WIN_ROOTS_MAX} write roots): ${named}${dropped.length > 5 ? ", …" : ""}. Run it in one of them, or ask to run it outside the sandbox.\n`;
}

/** The command's note when a write at the home's top, or in the person's AppData, was refused (the Windows reviewer's
 *  ruling 4: the bot saw only the shell's "Permission denied"): one line saying why and what to do. Looks for a path in
 *  the shell's refusal that sits directly in the home, or in AppData, and is no write root. */
export function homeTopRefusalNote(stderr: string, home: string, roots: readonly string[]): string | null {
  if (!/Permission denied|Access to the path .* is denied|Access is denied/i.test(stderr)) return null;
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const homePat = home.split(/[\\/]+/).filter((x) => x !== "").map(esc).join("[\\\\/]");
  const re = new RegExp(`${homePat}[\\\\/]([^\\\\/:'"\\r\\n]+)([\\\\/]?)`, "gi");
  for (const m of stderr.matchAll(re)) {
    const name = m[1]!.trim();
    const deeper = m[2] !== "";
    const inAppData = name.toLowerCase() === "appdata";
    const atTop = !deeper && name !== "" && !roots.some((r) => within(win32.join(home, name), r));
    if (inAppData || atTop) return "moss: at this level a command writes inside the home's existing folders, never at the home's top or in its AppData; work inside an existing folder, or ask to run this command outside the sandbox.\n";
  }
  return null;
}
