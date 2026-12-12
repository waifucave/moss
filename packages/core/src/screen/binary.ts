// Where the engine finds its screen helper, `moss-screen` (native/screen): beside its own executable, with the
// executable's links resolved first, the way `links/sidecar-binary.ts` finds `moss-link`. Never from the environment or
// the PATH. A compiled engine on macOS has it beside it; an engine run from source (its executable is Bun) has none, and
// Windows and Linux have no helper yet: each says so, and the screen calls answer with that reason.
import { existsSync, realpathSync } from "node:fs";
import { posix, win32 } from "node:path";
import type { SpawnHelper } from "./helper";
import { spawnHelperProcess } from "./process";

export function screenBinaryName(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? "moss-screen.exe" : "moss-screen";
}

/** The helper beside the daemon's executable, with the executable's links resolved first. */
export function bundledScreenBinary(
  execPath: string = process.execPath,
  platform: NodeJS.Platform = process.platform,
  realpath: (p: string) => string = realpathSync,
): string {
  const path = platform === "win32" ? win32 : posix;
  return path.join(path.dirname(realpath(execPath)), screenBinaryName(platform));
}

export type ScreenHelperChoice = { spawn: SpawnHelper } | { unavailable: string };

/** The helper this computer has, or why it has none. */
export function screenHelperFor(
  o: { platform?: NodeJS.Platform; execPath?: string; exists?: (path: string) => boolean; realpath?: (p: string) => string } = {},
): ScreenHelperChoice {
  const platform = o.platform ?? process.platform;
  if (platform !== "darwin") return { unavailable: platform === "win32" ? "screen control isn't on Windows yet" : "screen control isn't on Linux yet" };
  let binary: string;
  try {
    binary = bundledScreenBinary(o.execPath, platform, o.realpath);
  } catch {
    return { unavailable: "the screen helper isn't installed with this program" };
  }
  if (!(o.exists ?? existsSync)(binary)) return { unavailable: "the screen helper isn't installed with this program" };
  return { spawn: (io) => spawnHelperProcess(binary, io) };
}
