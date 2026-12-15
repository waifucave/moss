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
    /** The version the "released" state names its files by (scripts/release/artifacts.ts). Never shown while unreleased. */
    version: string;
    /** Whether the owner has published the Homebrew casks (waifucave/homebrew-moss) and the winget manifests. */
    homebrew: boolean;
    winget: boolean;
  };
  /** The repository's https address, the base of every download (`<repository>/releases/download/v<version>/<file>`). */
  repository: string;
  /** What /.well-known/ says about the two phone apps (see site.json). */
  phones: {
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
  if (typeof r.version !== "string" || !/^\d+\.\d+\.\d+$/.test(r.version)) return `release.version ${JSON.stringify(r.version)} is not N.N.N`;
  if (typeof r.homebrew !== "boolean" || typeof r.winget !== "boolean") return "release.homebrew and release.winget are true or false";
  if (typeof v.repository !== "string" || !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(v.repository)) return `repository ${JSON.stringify(v.repository)} is not a GitHub repository's address`;
  const ph = v.phones;
  if (ph === undefined || typeof ph !== "object" || ph === null) return "site.json has no phones";
  if (typeof ph.appleTeamId !== "string" || !(/^[A-Z0-9]{10}$/.test(ph.appleTeamId) || isPlaceholder(ph.appleTeamId))) return `phones.appleTeamId ${JSON.stringify(ph.appleTeamId)} is not an Apple team id (ten letters and digits)`;
  if (!Array.isArray(ph.androidSha256) || ph.androidSha256.length === 0) return "phones.androidSha256 is a list of at least one fingerprint";
  for (const f of ph.androidSha256) if (typeof f !== "string" || !(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(f) || isPlaceholder(f))) return `phones.androidSha256 holds ${JSON.stringify(f)}, which is not 32 colon-separated hex bytes`;
  return undefined;
}

export function readConfig(file = join(SITE_DIR, "site.json")): SiteConfig {
  const value: unknown = JSON.parse(readFileSync(file, "utf8"));
  const problem = configProblem(value);
  if (problem !== undefined) throw new Error(`${file}: ${problem}`);
  return value as SiteConfig;
}

/** A copy of `base` with some switches changed: how the check and the tests build both states. */
export function withSwitches(base: SiteConfig, change: { state?: ReleaseState; homebrew?: boolean; winget?: boolean }): SiteConfig {
  return {
    ...base,
    release: {
      ...base.release,
      state: change.state ?? base.release.state,
      homebrew: change.homebrew ?? base.release.homebrew,
      winget: change.winget ?? base.release.winget,
    },
  };
}
