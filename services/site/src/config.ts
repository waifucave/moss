// The site's switches (site.json) and where things are. One reader, so the build, the check and the tests agree.
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** services/site */
export const SITE_DIR = join(import.meta.dir, "..");
/** The repository's root. */
export const REPO_ROOT = join(SITE_DIR, "..", "..");

export type ReleaseState = "unreleased" | "released";

export interface SiteConfig {
  release: {
    state: ReleaseState;
    /** The repository's VERSION, by which the "released" state names its files (scripts/release/artifacts.ts). Not in site.json. Never shown while unreleased. */
    version: string;
    /** Whether the owner has published the Homebrew casks (waifucave/homebrew-moss) and the winget manifests. */
    homebrew: boolean;
    winget: boolean;
  };
  /** The repository's https address, the base of every download (`<repository>/releases/download/v<version>/<file>`). */
  repository: string;
  /** Who answers for the privacy policy: shown on it and on the page about deleting an account. Empty until the owner has said it. */
  contact: { name: string; address: string; email: string; /** The day the policy holds from, as it is shown. */ since: string };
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
  if (who === undefined || who === null || [who.name, who.address, who.email, who.since].some((x) => typeof x !== "string")) return "site.json has no contact: name, address, email and since, each empty until the owner has said it";
  if ((r.state === "released" || ph.state === "released") && [who.name, who.email, who.since].some((x) => x === "")) return "a released site needs contact.name, contact.email and contact.since: the privacy policy says who answers for it, and from when it holds";
  if (typeof ph.appleTeamId !== "string" || !(/^[A-Z0-9]{10}$/.test(ph.appleTeamId) || isPlaceholder(ph.appleTeamId))) return `phones.appleTeamId ${JSON.stringify(ph.appleTeamId)} is not an Apple team id (ten letters and digits)`;
  if (!Array.isArray(ph.androidSha256)) return "phones.androidSha256 is a list of fingerprints (empty while none is known)";
  for (const f of ph.androidSha256) if (typeof f !== "string" || !(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(f) || isPlaceholder(f))) return `phones.androidSha256 holds ${JSON.stringify(f)}, which is not 32 colon-separated hex bytes`;
  return undefined;
}

export function readConfig(file = join(SITE_DIR, "site.json")): SiteConfig {
  const value = JSON.parse(readFileSync(file, "utf8")) as { release?: object };
  if (typeof value.release === "object") value.release = { ...value.release, version: readFileSync(join(REPO_ROOT, "VERSION"), "utf8").trim() };
  const problem = configProblem(value);
  if (problem !== undefined) throw new Error(`${file}: ${problem}`);
  return value as unknown as SiteConfig;
}

/** A copy of `base` with some switches changed: how the check and the tests build both states. */
export function withSwitches(base: SiteConfig, change: { state?: ReleaseState; homebrew?: boolean; winget?: boolean; phones?: Partial<SiteConfig["phones"]>; contact?: SiteConfig["contact"] }): SiteConfig {
  return {
    ...base,
    release: {
      ...base.release,
      state: change.state ?? base.release.state,
      homebrew: change.homebrew ?? base.release.homebrew,
      winget: change.winget ?? base.release.winget,
    },
    contact: change.contact ?? base.contact,
    phones: { ...base.phones, ...change.phones },
  };
}
