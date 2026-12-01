// Windows: a write root never holds a credential name (lane PW, the fully automatic level). At that level the user's
// home is written out entry by entry (`sandboxSettingsOf`: the MOSS home sits inside it), so `~\.cargo`, `~\.config`
// and the like became roots, and srt-win refuses the whole command when a write grant would be inherited by a path it
// excludes, by name, existing or not (`~\.cargo\credentials`). So a root that holds one of the credential names is
// written out by its entries in turn, down to the name, and the name itself is never a root: an ordinary command runs,
// and every credential name stays outside every root (a write there, to an existing file or a new one, is refused by
// the grant's absence; reads are the profile grant's exclusions and the per-exec read denies, as before).
import { lstatSync, readdirSync } from "node:fs";
import { win32 } from "node:path";
import { CODING_AGENT_SIGN_INS, secretReadPlaces } from "../contracts/fence";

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

export interface CredentialRootsOptions {
  /** A folder's entries with whether each is a plain folder, file or link (tests pass a fake). */
  list?: (dir: string) => readonly { name: string; kind: "folder" | "file" | "link" | "other" }[] | undefined;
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

/** `roots` with every root that holds a credential name written out by its entries (down to the name; a link or an
 *  entry that can't be read is left out), and every root at or inside a credential name dropped. Roots that hold none
 *  are kept as they are. */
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
      if (e.kind === "file") { if (!places.some((c) => within(p, c))) out.push(p); continue; }
      visit(p, depth + 1);
    }
  };
  for (const r of roots) visit(r, 0);
  return out;
}
