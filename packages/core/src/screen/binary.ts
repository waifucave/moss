// Where the engine finds its screen helper and how it starts it. The helper is `moss-screen`, the executable of its own app,
// "MOSS Screen.app" ("MOSS Screen Dev.app" on the dev profile; native/screen), which alone holds the two macOS grants (Screen
// Recording, Accessibility). `bundledScreenBinary` is the ONE place that says where the app sits; nothing else assumes the folder.
// Today that is beside the engine's own executable, with the executable's links resolved first, the way `links/sidecar-binary.ts`
// finds `moss-link`. Never from the environment or the PATH. An engine run from source (its executable is Bun) has none, and
// Windows and Linux have no helper yet: each says so, and the screen calls answer with that reason.
//
// The start is the spawn trampoline on the plugin Bun (`process.ts`). When either is missing the helper is unavailable, with a plain
// reason, and the program is never started any other way: a start by the engine itself would put the grants on the engine.
import { existsSync, realpathSync } from "node:fs";
import { dirname, join, posix, win32 } from "node:path";
import { resolveMossHome } from "../moss-dir";
import { checkRunFiles, sha256Hex } from "../plugin-host/run-file";
import { resolveMossProfile, type MossProfile } from "../profile";
import { SPAWN_TRAMPOLINE_FILE, SPAWN_TRAMPOLINE_SOURCE } from "../registry/plugin-fence";
import { ensurePluginRunFiles, pluginBun } from "../registry/plugin-run";
import type { SpawnHelper } from "./helper";
import { HELPER_RUNTIME_MISSING } from "./permissions";
import { spawnHelperProcess, type HelperLaunch } from "./process";

export function screenBinaryName(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? "moss-screen.exe" : "moss-screen";
}

/** The app's folder name for a profile. */
export function screenAppName(profile: MossProfile): string {
  return profile === "dev" ? "MOSS Screen Dev.app" : "MOSS Screen.app";
}

/** THE lookup: the helper's executable inside its app, in the folder the engine's own executable really sits in
 *  (`<engine's real folder>/MOSS Screen[ Dev].app/Contents/MacOS/moss-screen`). */
export function bundledScreenBinary(
  o: { execPath?: string; platform?: NodeJS.Platform; profile?: MossProfile; realpath?: (p: string) => string } = {},
): string {
  const platform = o.platform ?? process.platform;
  const path = platform === "win32" ? win32 : posix;
  const real = (o.realpath ?? realpathSync)(o.execPath ?? process.execPath);
  return path.join(path.dirname(real), screenAppName(o.profile ?? resolveMossProfile()), "Contents", "MacOS", screenBinaryName(platform));
}

export type ScreenHelperChoice = { spawn: SpawnHelper } | { unavailable: string };

export interface ScreenHelperOptions {
  platform?: NodeJS.Platform;
  execPath?: string;
  profile?: MossProfile;
  exists?: (path: string) => boolean;
  realpath?: (p: string) => string;
  /** The MOSS home whose run folder holds the trampoline (the daemon's own by default). */
  mossHome?: string;
  /** What starts the helper (the plugin Bun and the trampoline), asked at each start; throws when either is missing. Tests give theirs. */
  launch?: () => HelperLaunch;
}

/** The plugin Bun and the trampoline, as `ensurePluginRunFiles` lays them out in the run folder. Throws (with the plain reason) when either is missing. */
export function helperLaunchFor(mossHome: string = resolveMossHome()): HelperLaunch {
  try {
    const bun = pluginBun(mossHome);
    const files = ensurePluginRunFiles(join(mossHome, "run"), { mossHome });
    const trampoline = join(dirname(files.guard), SPAWN_TRAMPOLINE_FILE);
    // The file the engine wrote, unchanged since: a rewritten trampoline never starts the helper.
    checkRunFiles([{ path: trampoline, sha256: sha256Hex(SPAWN_TRAMPOLINE_SOURCE) }], "the screen helper's trampoline");
    return { bun, trampoline };
  } catch {
    throw new Error(HELPER_RUNTIME_MISSING);
  }
}

/** The helper this computer has, or why it has none. */
export function screenHelperFor(o: ScreenHelperOptions = {}): ScreenHelperChoice {
  const platform = o.platform ?? process.platform;
  if (platform !== "darwin") return { unavailable: platform === "win32" ? "screen control isn't on Windows yet" : "screen control isn't on Linux yet" };
  let binary: string;
  try {
    binary = bundledScreenBinary({ platform, ...(o.execPath !== undefined ? { execPath: o.execPath } : {}), ...(o.profile !== undefined ? { profile: o.profile } : {}), ...(o.realpath !== undefined ? { realpath: o.realpath } : {}) });
  } catch {
    return { unavailable: "the screen helper isn't installed with this program" };
  }
  if (!(o.exists ?? existsSync)(binary)) return { unavailable: "the screen helper isn't installed with this program" };
  // The plugin runtime is looked for when the helper is first needed: a missing one makes the start throw, which is said as "unavailable".
  return { spawn: (io) => spawnHelperProcess(binary, io, (o.launch ?? (() => helperLaunchFor(o.mossHome)))()) };
}
