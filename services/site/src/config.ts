// The site's switches (site.json) and where things are. One reader, so the build, the check and the tests agree.
import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";

/** services/site */
export const SITE_DIR = join(import.meta.dir, "..");
/** The repository's root. */
export const REPO_ROOT = join(SITE_DIR, "..", "..");

export type ReleaseState = "unreleased" | "released";

/** The environment variable that names the contact's file, JSON outside this repository: the repository is public, and who answers is never written into it. */
export const CONTACT_ENV = "MOSS_SITE_CONTACT";

export interface Contact {
  name: string;
  /** The postal address; a new line in it is a new line on the page. */
  address: string;
  email: string;
  /** The day the policy holds from, as YYYY-MM-DD; each page writes it in its own language. */
  since: string;
  /** The company's number in its register, where it has one. */
  number?: string;
}

const NEEDED = ["name", "email", "since"] as const;

/** Which of the fields a released site needs are empty. */
export const missingContact = (c: Contact): string[] => NEEDED.filter((k) => c[k].trim() === "").map((k) => `contact.${k}`);

/** Why `value` is no contact, or undefined when it is. It names the field and never says what stands in it. */
function contactProblem(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return "contact is not an object";
  const c = value as Record<string, unknown>;
  if (Object.keys(c).some((k) => !["name", "address", "email", "since", "number"].includes(k))) return "contact has a field that isn't name, address, email, since or number";
  for (const k of ["name", "address", "email", "since"]) if (typeof c[k] !== "string") return `contact.${k} is not a text`;
  if (c.number !== undefined && typeof c.number !== "string") return "contact.number is not a text";
  if (c.email !== "" && !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(c.email as string)) return "contact.email is not an email address";
  if (c.since !== "" && !isDay(c.since as string)) return "contact.since is not a day written as YYYY-MM-DD";
  return undefined;
}

const isDay = (v: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v);

/** The contact in `file`. What is wrong with the file is said without its path and without a word from it: a build's log may be public. */
function readContact(file: string): Contact {
  const wrong = (why: string) => new Error(`the file ${CONTACT_ENV} names ${why}`);
  let real: string, text: string;
  try {
    real = realpathSync(resolve(file));
    text = readFileSync(real, "utf8");
  } catch { throw wrong("can't be read"); }
  const inside = relative(realpathSync(REPO_ROOT), real);
  if (!inside.startsWith("..") && !isAbsolute(inside)) throw wrong("is inside this repository, which is public: keep it elsewhere");
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw wrong("is not JSON"); }
  const whole = typeof value === "object" && value !== null && !Array.isArray(value) ? { name: "", address: "", email: "", since: "", ...value } : value;
  const problem = contactProblem(whole);
  if (problem !== undefined) throw wrong(`can't be used: ${problem}`);
  return whole as Contact;
}

export interface SiteConfig {
  release: {
    state: ReleaseState;
    /** The release is a beta: the page says so, and what that means for updates. */
    beta: boolean;
    /** Each file's size in bytes by its name, from sizes.json (scripts/release/say-released.ts writes it from the release's own files). Empty for another version than this one. */
    sizes: Record<string, number>;
    /** The repository's VERSION, by which the "released" state names its files (scripts/release/artifacts.ts). Not in site.json. Never shown while unreleased. */
    version: string;
    /** Whether the owner has published the Homebrew casks (waifucave/homebrew-moss) and the winget manifests. */
    homebrew: boolean;
    winget: boolean;
  };
  /** The repository's https address, the base of every download (`<repository>/releases/download/v<version>/<file>`). */
  repository: string;
  /** Who answers for the privacy policy: shown on it and on the page about deleting an account. Always empty in site.json: it comes from the file `CONTACT_ENV` names. */
  contact: Contact;
  /** The two phone apps: where they are got, and what /.well-known/ says about them (see site.json). */
  phones: {
    state: ReleaseState;
    /** Each app's TestFlight or App Store address; empty while there is none. */
    apple: Record<"moss" | "code", string>;
    /** Each app's Google Play address; empty while there is none. The APKs are at the release. */
    play: Record<"moss" | "code", string>;
    /** The Apple team that signs the iPhone apps: ten letters and digits, or a REPLACE_WITH_ placeholder. */
    appleTeamId: string;
    /** SHA-256 fingerprints of the certificate(s) that sign the Android apps: 32 colon-separated hex bytes each, or a placeholder. */
    androidSha256: string[];
  };
}

/** A value in site.json that stands for something the owner has yet to supply. */
export const isPlaceholder = (v: string): boolean => v.startsWith("REPLACE_WITH_");

/** Why `value` is not a site config, or undefined when it is. */
export function configProblem(value: unknown): string | undefined {
  const v = value as Partial<SiteConfig> | null;
  if (v === null || typeof v !== "object") return "site.json is not an object";
  const r = v.release;
  if (r === undefined || typeof r !== "object") return "site.json has no release";
  if (r.state !== "unreleased" && r.state !== "released") return `release.state is ${JSON.stringify(r.state)}: "unreleased" or "released"`;
  if (r.version === undefined) return "no version: the repository's VERSION is read into release.version";
  if (typeof r.version !== "string" || !/^\d+\.\d+\.\d+$/.test(r.version)) return `release.version ${JSON.stringify(r.version)} is not N.N.N`;
  if (typeof r.beta !== "boolean") return "release.beta is true or false";
  if (typeof r.homebrew !== "boolean" || typeof r.winget !== "boolean") return "release.homebrew and release.winget are true or false";
  if (typeof v.repository !== "string" || !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(v.repository)) return `repository ${JSON.stringify(v.repository)} is not a GitHub repository's address`;
  const ph = v.phones;
  if (ph === undefined || typeof ph !== "object" || ph === null) return "site.json has no phones";
  if (ph.state !== "unreleased" && ph.state !== "released") return `phones.state is ${JSON.stringify(ph.state)}: "unreleased" or "released"`;
  for (const app of ["moss", "code"] as const) {
    if (typeof ph.apple?.[app] !== "string" || !/^(|https:\/\/(testflight\.apple\.com\/join\/\w+|apps\.apple\.com\/[\w./-]+))$/.test(ph.apple[app])) return `phones.apple.${app} is empty, or an address at testflight.apple.com/join/ or apps.apple.com`;
    if (typeof ph.play?.[app] !== "string" || !/^(|https:\/\/play\.google\.com\/store\/apps\/details\?id=[\w.]+)$/.test(ph.play[app])) return `phones.play.${app} is empty, or an address at play.google.com/store/apps/details?id=`;
  }
  const who = v.contact;
  const wrong = contactProblem(who);
  if (wrong !== undefined) return wrong;
  const missing = missingContact(who!);
  if ((r.state === "released" || ph.state === "released") && missing.length > 0) return `a released site needs ${missing.join(", ")}, from the file ${CONTACT_ENV} names: the privacy policy says who answers for it, and from when it holds`;
  if (typeof ph.appleTeamId !== "string" || !(/^[A-Z0-9]{10}$/.test(ph.appleTeamId) || isPlaceholder(ph.appleTeamId))) return `phones.appleTeamId ${JSON.stringify(ph.appleTeamId)} is not an Apple team id (ten letters and digits)`;
  if (!Array.isArray(ph.androidSha256)) return "phones.androidSha256 is a list of fingerprints (empty while none is known)";
  for (const f of ph.androidSha256) if (typeof f !== "string" || !(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(f) || isPlaceholder(f))) return `phones.androidSha256 holds ${JSON.stringify(f)}, which is not 32 colon-separated hex bytes`;
  return undefined;
}

/** The sizes file (`sizes.json`): the version it is of, and each file's bytes. */
export const SIZES_FILE = join(SITE_DIR, "sizes.json");
export const sizesOf = (version: string, file = SIZES_FILE): Record<string, number> => {
  const s = JSON.parse(readFileSync(file, "utf8")) as { version: string; files: Record<string, number> };
  return s.version === version ? s.files : {};
};

/** site.json with the contact from the file outside the repository. `contactFile`: null reads none, whatever the environment says. */
export function readConfig(file = join(SITE_DIR, "site.json"), contactFile: string | null = process.env[CONTACT_ENV] || null): SiteConfig {
  const value = JSON.parse(readFileSync(file, "utf8")) as { release?: object; contact?: object };
  if (Object.values(value.contact ?? {}).some((x) => x !== "")) throw new Error(`${file}: contact stays empty here, the repository is public: it comes from the file ${CONTACT_ENV} names`);
  if (contactFile !== null) value.contact = readContact(contactFile);
  if (typeof value.release === "object") {
    const version = readFileSync(join(REPO_ROOT, "VERSION"), "utf8").trim();
    value.release = { ...value.release, version, sizes: sizesOf(version) };
  }
  const problem = configProblem(value);
  if (problem !== undefined) throw new Error(`${file}: ${problem}`);
  return value as unknown as SiteConfig;
}

/** A copy of `base` with some switches changed: how the check and the tests build both states. */
export function withSwitches(base: SiteConfig, change: { state?: ReleaseState; beta?: boolean; sizes?: Record<string, number>; homebrew?: boolean; winget?: boolean; phones?: Partial<SiteConfig["phones"]>; contact?: Contact }): SiteConfig {
  return {
    ...base,
    release: {
      ...base.release,
      state: change.state ?? base.release.state,
      beta: change.beta ?? base.release.beta,
      sizes: change.sizes ?? base.release.sizes,
      homebrew: change.homebrew ?? base.release.homebrew,
      winget: change.winget ?? base.release.winget,
    },
    contact: change.contact ?? base.contact,
    phones: { ...base.phones, ...change.phones },
  };
}
