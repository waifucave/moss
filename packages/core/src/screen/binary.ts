// Where the engine finds its screen helper and how it starts it. The helper is `moss-screen`, the executable of its own app,
// "MOSS Screen.app" (the same folder name in both profiles, since the dev and dist homes already differ; the dev build's identifier is
// `com.waifucave.moss.screen.dev` and its display name "MOSS Screen Dev"; native/screen), which alone holds the two macOS grants (Screen
// Recording, Accessibility). `bundledScreenBinary` is the ONE place that says where the app sits; nothing else assumes the folder.
// Today that is beside the engine's own executable, with the executable's links resolved first, the way `links/sidecar-binary.ts`
// finds `moss-link`. Never from the environment or the PATH. An engine run from source (its executable is Bun) has none.
// Per OS: macOS `<engine's folder>/MOSS Screen.app/Contents/MacOS/moss-screen`; Windows `<engine's folder>\moss-screen.exe`; Linux
// `<engine's folder>/moss-screen`. A missing file says "the screen helper isn't installed with this program".
//
// On macOS the start is the spawn trampoline on the plugin Bun (`process.ts`). When either is missing the helper is unavailable, with
// a plain reason, and the program is never started any other way there: a start by the engine itself would put the grants on the
// engine. Windows and Linux have no grants to put anywhere, so the engine starts the helper directly as its own child.
import { existsSync, realpathSync } from "node:fs";
import { dirname, join, posix, win32 } from "node:path";
import { resolveMossHome } from "../moss-dir";
import { checkRunFiles, sha256Hex } from "../plugin-host/run-file";
import { SPAWN_TRAMPOLINE_FILE, SPAWN_TRAMPOLINE_SOURCE } from "../registry/plugin-fence";
import { ensurePluginRunFiles, pluginBun } from "../registry/plugin-run";
import { NO_DESKTOP_SESSION, readDesktopSession, type DesktopSession } from "./desktop-session";
import type { ScreenHelperStart } from "./helper";
import { HELPER_RUNTIME_MISSING, type ScreenGrants } from "./permissions";
import { spawnHelperDirect, spawnHelperProcess, windowsHelperEnv, type HelperLaunch } from "./process";
import { fileRestoreTokenStore, restoreTokenPath, type RestoreTokenStore } from "./restore-token";

const NOT_INSTALLED = "the screen helper isn't installed with this program";
const NO_HELPER_HERE = "screen control isn't on this kind of environment";

export function screenBinaryName(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? "moss-screen.exe" : "moss-screen";
}

/** The app's folder name, the same in both profiles. */
export const SCREEN_APP_NAME = "MOSS Screen.app";

/** THE lookup: the helper's executable inside its app, in the folder the engine's own executable really sits in
 *  (`<engine's real folder>/MOSS Screen.app/Contents/MacOS/moss-screen`). */
export function bundledScreenBinary(
  o: { execPath?: string; platform?: NodeJS.Platform; realpath?: (p: string) => string } = {},
): string {
  const platform = o.platform ?? process.platform;
  const path = platform === "win32" ? win32 : posix;
  const real = (o.realpath ?? realpathSync)(o.execPath ?? process.execPath);
  // Windows and Linux: the executable itself, beside the engine's.
  if (platform !== "darwin") return path.join(path.dirname(real), screenBinaryName(platform));
  return path.join(path.dirname(real), SCREEN_APP_NAME, "Contents", "MacOS", screenBinaryName(platform));
}

/** The helper's app opened as its guide (`moss-screen --guide`), through Launch Services: a program of its own that may come to the front. */
export async function openGuide(binary: string, open: (args: string[]) => Promise<number | null> = async (args) => await Bun.spawn(["/usr/bin/open", ...args], { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).exited): Promise<void> {
  const code = await open(["-n", "-a", posix.dirname(posix.dirname(posix.dirname(binary))), "--args", "--guide"]);
  if (code !== 0) throw new Error("MOSS Screen couldn't be opened");
}

/** What macOS gives the helper now, from a new process of it that says so and ends (`moss-screen --grants`): one that runs already doesn't see Screen
 *  Recording being switched on. `start` runs the process and gives its output. */
export async function grantsNow(start: () => Promise<string>): Promise<ScreenGrants> {
  let e: { screenRecording?: unknown; accessibility?: unknown; limited?: unknown } = {};
  try { e = JSON.parse(await start()) as typeof e; } catch { throw new Error("the screen helper didn't say what is allowed"); }
  return { screenRecording: e.screenRecording === true, accessibility: e.accessibility === true, ...(e.limited === true ? { limited: true } : {}) };
}

const GRANTS_MS = 5_000;
/** The output of a process of the helper that ends by itself. */
function outputOf(binary: string, launch: HelperLaunch, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    const p = spawnHelperProcess(binary, { data: (c) => { chunks.push(c); }, exit: () => { clearTimeout(timer); resolve(Buffer.concat(chunks).toString("utf8")); } }, launch, args);
    const timer = setTimeout(() => { p.kill(); reject(new Error("the screen helper didn't say what is allowed")); }, GRANTS_MS);
  });
}

export type ScreenHelperChoice = ScreenHelperStart | { unavailable: string };

export interface ScreenHelperOptions {
  platform?: NodeJS.Platform;
  execPath?: string;
  exists?: (path: string) => boolean;
  realpath?: (p: string) => string;
  /** The MOSS home whose run folder holds the trampoline (the daemon's own by default). */
  mossHome?: string;
  /** What starts the helper (the plugin Bun and the trampoline), asked at each start; throws when either is missing. Tests give theirs. */
  launch?: () => HelperLaunch;
  /** Linux: the desktop session now (the user manager's variables); tests give theirs. */
  desktop?: () => Promise<DesktopSession | undefined>;
  /** Windows: the engine's environment SystemRoot is taken from. */
  env?: Readonly<Record<string, string | undefined>>;
  /** Linux: where a Wayland desktop's restore token is kept (a file in the MOSS home by default, made only when a token comes). */
  restoreToken?: RestoreTokenStore;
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
  if (platform !== "darwin" && platform !== "win32" && platform !== "linux") return { unavailable: NO_HELPER_HERE };
  let binary: string;
  try {
    binary = bundledScreenBinary({ platform, ...(o.execPath !== undefined ? { execPath: o.execPath } : {}), ...(o.realpath !== undefined ? { realpath: o.realpath } : {}) });
  } catch {
    return { unavailable: NOT_INSTALLED };
  }
  if (!(o.exists ?? existsSync)(binary)) return { unavailable: NOT_INSTALLED };
  if (platform === "win32") {
    return { os: "windows", spawn: (io) => spawnHelperDirect(binary, io, "win32", windowsHelperEnv(o.env)) };
  }
  if (platform === "linux") {
    // The session is read when the helper is about to start (`desktop`, awaited by the host), and the helper gets its seven variables.
    let session: DesktopSession | undefined;
    const read = o.desktop ?? (() => readDesktopSession());
    const restoreToken = o.restoreToken ?? fileRestoreTokenStore(() => restoreTokenPath(o.mossHome ?? resolveMossHome()));
    return {
      os: "linux",
      restoreToken,
      desktop: async () => (session = await read()),
      spawn: (io) => {
        if (session === undefined) throw new Error(NO_DESKTOP_SESSION);
        return spawnHelperDirect(binary, io, "linux", session.env);
      },
    };
  }
  // The plugin runtime is looked for when the helper is first needed: a missing one makes the start throw, which is said as "unavailable".
  const launch = o.launch ?? (() => helperLaunchFor(o.mossHome));
  return {
    spawn: (io) => spawnHelperProcess(binary, io, launch()),
    grants: () => grantsNow(async () => await outputOf(binary, launch(), ["--grants"])),
    guide: () => openGuide(binary),
  };
}
