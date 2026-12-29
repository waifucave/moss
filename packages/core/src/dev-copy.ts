// The dev copy (`bun run dev:copy`, scripts/dev-copy.ts): MOSS Dev and MOSS Code Dev built from one pushed commit and run next to
// the installed apps on the dev profile's own home. The command sets `MOSS_DEV_COPY=1` for the engine it starts, and names the app copy that carries
// the background host (`MOSS_DEV_COPY_HOST`): the engine starts that host alone, and it goes when both dev apps are quit. While the installed
// MOSS's own host runs, or with no host of its own, the island is left out: the router puts each card in the dev window (its fallback card when the
// window isn't in front), as it does for a host the engine gave up on. It also has the plugins that wait only for their service to be live
// (`tryServices`, contracts/plugin-registry-rules.ts), so that the service can be tried. Two engines would otherwise each draw an island at the same
// notch. Honoured only on the dev profile and never in a release build (`DIST_BUILD`), whatever the environment says.
import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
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

/** The app copy whose helper is the dev copy's background host. */
export const DEV_COPY_HOST_ENV = "MOSS_DEV_COPY_HOST";
/** That copy, for the dev copy's engine alone. */
export function devCopyHostBundle(env: Record<string, string | undefined>, profile: MossProfile, distBuild: boolean): string | undefined {
  const path = env[DEV_COPY_HOST_ENV];
  return devCopyNoIsland(env, profile, distBuild) && path !== undefined && isAbsolute(path) && path.endsWith(".app") ? path : undefined;
}

/** Whether the installed MOSS's background host runs (macOS): it draws an island and a pill of its own, so the dev copy keeps its own two away. Read only: the
 *  pid its host wrote under `~/.moss`, whether that process runs, and that its program is the installed host's. Its lock is never tried and nothing of it is
 *  touched. Nothing waits for it: `ps` is asked once for each pid. */
export async function lookForInstalledHost(o: { userHome?: string; image?: (pid: number) => Promise<string | undefined>; alive?: (pid: number) => boolean } = {}): Promise<boolean> {
  try {
    const pid = Number((await readFile(join(o.userHome ?? homedir(), ".moss", "run", "host.lock"), "utf8")).trim().split(/\s+/)[0]);
    if (!Number.isInteger(pid) || pid <= 1) return false;
    if (o.alive === undefined) process.kill(pid, 0); // (throws when nothing runs under it)
    else if (!o.alive(pid)) return false;
    if (installedSeen?.pid !== pid || o.image !== undefined) installedSeen = { pid, host: /\/MOSS Host\.app\/Contents\/MacOS\/[^/]+$/.test((await (o.image ?? imageOf)(pid)) ?? "") };
    return installedSeen.host;
  } catch { return false; }
}
let installedSeen: { pid: number; host: boolean } | undefined;
const imageOf = (pid: number): Promise<string> => new Promise((done, no) => { execFile("ps", ["-o", "comm=", "-p", String(pid)], { encoding: "utf8", timeout: 5_000 }, (err, out) => (err === null ? done(out.trim()) : no(err))); });
/** How often the dev copy looks whether the installed MOSS's host came or went. */
export const INSTALLED_HOST_LOOK_MS = 30_000;

/** Looks now and every `INSTALLED_HOST_LOOK_MS`: `heard` the first answer and each other one after it. The returned function ends it. */
export function followInstalledHost(heard: (up: boolean) => void, look: () => Promise<boolean> = lookForInstalledHost, every = INSTALLED_HOST_LOOK_MS): () => void {
  let was: boolean | undefined, over = false;
  const once = (): void => void look().then((up) => { if (over || up === was) return; was = up; heard(up); });
  once();
  const timer = setInterval(once, every);
  timer.unref();
  return () => { over = true; clearInterval(timer); };
}

/** Whether this engine is the dev copy's, whose windows draw no island: the variable is `1`, the profile is dev, the build isn't a release. */
export function devCopyNoIsland(env: Record<string, string | undefined>, profile: MossProfile, distBuild: boolean): boolean {
  return !distBuild && profile === "dev" && env[DEV_COPY_ENV] === "1";
}
