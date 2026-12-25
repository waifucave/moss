// The dev copy (`bun run dev:copy`, scripts/dev-copy.ts): MOSS Dev and MOSS Code Dev built from one pushed commit and run next to
// the installed apps on the dev profile's own home. The command sets `MOSS_DEV_COPY=1` for the engine it starts; that engine then
// leaves the island out: no window or host draws one, and the router puts each card in the dev window (its fallback card when the
// window isn't in front), as it does for a host the engine gave up on. It also has the plugins that wait only for their service to be live
// (`tryServices`, contracts/plugin-registry-rules.ts), so that the service can be tried. Two engines would otherwise each draw an island at the same
// notch. Honoured only on the dev profile and never in a release build (`DIST_BUILD`), whatever the environment says.
import { statSync } from "node:fs";
import type { MossProfile } from "./profile";

/** The variable the dev copy sets for its engine and its two apps. */
export const DEV_COPY_ENV = "MOSS_DEV_COPY";
/** What it runs: "lane/x · abc1234" (packages/app-release/src/dev-copy.ts's `DEV_COPY_MARK_ENV`, which a test holds equal). */
export const DEV_COPY_MARK_ENV = "MOSS_DEV_COPY_MARK";

/** What this engine says it is beside its release, for Settings: when it was built (a release build's stamp, a dev copy's own file) and
 *  the dev copy's commit. */
export function engineAbout(o: { build?: string; env: Record<string, string | undefined>; devCopy: boolean; binary: string }): { builtAt?: number; mark?: string } {
  if (o.build !== undefined) {
    const p = o.build.match(/\d\d/g)!.map(Number);
    return { builtAt: Date.UTC(p[0]! * 100 + p[1]!, p[2]! - 1, p[3]!, p[4]!, p[5]!, p[6]!) };
  }
  if (!o.devCopy) return {};
  const mark = o.env[DEV_COPY_MARK_ENV];
  let builtAt: number | undefined;
  try { builtAt = Math.floor(statSync(o.binary).mtimeMs); } catch { /* no file to read: no time */ }
  return { ...(builtAt !== undefined ? { builtAt } : {}), ...(mark !== undefined && mark.length > 0 && mark.length <= 120 ? { mark } : {}) };
}

/** Whether this engine is the dev copy's, which draws no island: the variable is `1`, the profile is dev, the build isn't a release. */
export function devCopyNoIsland(env: Record<string, string | undefined>, profile: MossProfile, distBuild: boolean): boolean {
  return !distBuild && profile === "dev" && env[DEV_COPY_ENV] === "1";
}
