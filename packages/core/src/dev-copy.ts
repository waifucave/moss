// The dev copy (`bun run dev:copy`, scripts/dev-copy.ts): MOSS Dev and MOSS Code Dev built from one pushed commit and run next to
// the installed apps on the dev profile's own home. The command sets `MOSS_DEV_COPY=1` for the engine it starts; that engine then
// leaves the island out: no window or host draws one, and the router puts each card in the dev window (its fallback card when the
// window isn't in front), as it does for a host the engine gave up on. Two engines would otherwise each draw an island at the same
// notch. Honoured only on the dev profile and never in a release build (`DIST_BUILD`), whatever the environment says.
import type { MossProfile } from "./profile";

/** The variable the dev copy sets for its engine and its two apps. */
export const DEV_COPY_ENV = "MOSS_DEV_COPY";

/** Whether this engine is the dev copy's, which draws no island: the variable is `1`, the profile is dev, the build isn't a release. */
export function devCopyNoIsland(env: Record<string, string | undefined>, profile: MossProfile, distBuild: boolean): boolean {
  return !distBuild && profile === "dev" && env[DEV_COPY_ENV] === "1";
}
