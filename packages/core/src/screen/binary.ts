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
import { GUIDE_FILE } from "../bundled-identities";
import { resolveMossHome } from "../moss-dir";
import { checkRunFiles, sha256Hex } from "../plugin-host/run-file";
import { SPAWN_TRAMPOLINE_FILE, SPAWN_TRAMPOLINE_SOURCE } from "../registry/plugin-fence";
import { ensurePluginRunFiles, pluginBun, pluginBunForStart } from "../registry/plugin-run";
import type { Clip } from "./clip";
import { NO_DESKTOP_SESSION, readDesktopSession, type DesktopSession } from "./desktop-session";
import type { DisplayHelper, DisplayHelperSays } from "./display";
import type { HelperIo, HelperProcess, ScreenHelperStart } from "./helper";
import { HELPER_RUNTIME_MISSING, type ScreenGrants } from "./permissions";
import { spawnHelperDirect, spawnHelperProcess, spawnProcess, windowsHelperEnv, type HelperLaunch } from "./process";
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

/** Puts `clip` on this computer's clipboard: a short process of the helper that reads it on its input and ends (on X11 it leaves one behind that gives it to
 *  who pastes, until someone else copies). Writing it needs no permission. `env` is all the environment it gets. */
export async function copyHere(binary: string, clip: Clip, env: Record<string, string> = {}): Promise<void> {
  const p = Bun.spawn([binary, "--copy", clip.type], { stdin: Buffer.from(clip.data, "base64"), stdout: "ignore", stderr: "ignore", env, windowsHide: true });
  const over = setTimeout(() => p.kill(), 10_000);
  const code = await p.exited;
  clearTimeout(over);
  if (code !== 0) throw new Error("the clipboard couldn't be written");
}

/** Starts the helper that keeps the display on (`--awake`), for `DisplayKeeper`: the engine's own child, which needs no permission of macOS's and ends with
 *  its input. `undefined`: this computer has no helper, or nobody is signed in to a desktop. */
export async function startDisplayHelper(says: DisplayHelperSays, o: Pick<ScreenHelperOptions, "platform" | "execPath" | "realpath" | "exists" | "desktop" | "env"> = {}): Promise<DisplayHelper | undefined> {
  const platform = o.platform ?? process.platform;
  if (platform !== "darwin" && platform !== "win32" && platform !== "linux") return undefined;
  const binary = bundledScreenBinary({ platform, ...(o.execPath !== undefined ? { execPath: o.execPath } : {}), ...(o.realpath !== undefined ? { realpath: o.realpath } : {}) });
  if (!(o.exists ?? existsSync)(binary)) return undefined;
  const env = platform === "win32" ? windowsHelperEnv(o.env) : platform === "linux" ? (await (o.desktop ?? readDesktopSession)())?.env : {};
  return env === undefined ? undefined : displayProcess([binary, "--awake"], env, says);
}

/** Starts what opens this Mac's lock screen (`--unlock`), for `MossScreenOpener`: MOSS Screen itself, so that macOS's permission is its own. `undefined`: there
 *  is none here. */
export function startUnlockHelper(io: HelperIo, o: Pick<ScreenHelperOptions, "platform" | "execPath" | "realpath" | "exists" | "mossHome" | "launch"> = {}): HelperProcess | undefined {
  if ((o.platform ?? process.platform) !== "darwin") return undefined;
  const binary = bundledScreenBinary({ platform: "darwin", ...(o.execPath !== undefined ? { execPath: o.execPath } : {}), ...(o.realpath !== undefined ? { realpath: o.realpath } : {}) });
  if (!(o.exists ?? existsSync)(binary)) return undefined;
  return spawnHelperProcess(binary, io, (o.launch ?? (() => helperLaunchFor(o.mossHome)))(), ["--unlock"]);
}

/** The process behind it, by its command line (tests start a stand-in). */
export function displayProcess(argv: string[], env: Record<string, string>, says: DisplayHelperSays): DisplayHelper {
  let rest = "";
  const utf8 = new TextDecoder();
  const p = spawnProcess(argv, {
    data: (chunk) => {
      const lines = (rest + utf8.decode(chunk, { stream: true })).split("\n");
      rest = lines.pop()!.slice(-4_096);
      for (const l of lines) says.line(l);
    },
    exit: () => says.gone(),
  }, undefined, { env, windowsHide: true });
  return { look: () => { p.write(new TextEncoder().encode("look\n")); }, end: () => p.kill() };
}

/** The guide's program, inside the helper's app (`GUIDE_FILE`). */
export function guideBinary(binary: string): string {
  return posix.join(posix.dirname(posix.dirname(posix.dirname(binary))), GUIDE_FILE);
}

/** Starts the guide and reads its lines: each reading of the grants, and what it did. It is the engine's own child and not MOSS Screen, so nothing that
 *  happens to MOSS Screen while its permissions change takes the window away. */
export async function openGuide(binary: string, says: { grants(g: ScreenGrants): void; did(line: string): void }, spawn: (exe: string, io: HelperIo, args: readonly string[]) => unknown = (exe, io, args) => spawnProcess([exe, ...args], io), before?: string): Promise<{ ended: Promise<void> }> {
  let over: () => void = () => undefined;
  const ended = new Promise<void>((r) => { over = r; });
  let rest = "";
  const utf8 = new TextDecoder();
  const data = (chunk: Uint8Array): void => {
    rest = (rest + utf8.decode(chunk, { stream: true })).slice(-65_536);
    for (let nl = rest.indexOf("\n"); nl >= 0; nl = rest.indexOf("\n")) {
      const line = rest.slice(0, nl);
      rest = rest.slice(nl + 1);
      let e: { ev?: unknown; did?: unknown; screenRecording?: unknown; accessibility?: unknown; limited?: unknown };
      try { e = JSON.parse(line) as typeof e; } catch { continue; }
      if (e.ev === "permissions") says.grants(grantsOf(e));
      else if (e.ev === "guide" && typeof e.did === "string") says.did(line.slice(0, 200));
    }
  };
  try { spawn(guideBinary(binary), { data, exit: () => over() }, before === undefined ? [] : ["--before", before]); } catch { throw new Error("MOSS Screen's window couldn't be opened"); }
  return { ended };
}

function grantsOf(e: { screenRecording?: unknown; accessibility?: unknown; limited?: unknown }): ScreenGrants {
  return { screenRecording: e.screenRecording === true, accessibility: e.accessibility === true, ...(e.limited === true ? { limited: true } : {}) };
}

/** What macOS gives the helper now, from a new process of it that says so and ends (`moss-screen --grants`): one that runs already doesn't see Screen
 *  Recording being switched on. `start` runs the process and gives its output. */
export async function grantsNow(start: () => Promise<string>): Promise<ScreenGrants> {
  let e: { screenRecording?: unknown; accessibility?: unknown; limited?: unknown } = {};
  try { e = JSON.parse(await start()) as typeof e; } catch { throw new Error("the screen helper didn't say what is allowed"); }
  return grantsOf(e);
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

/** The check behind `helperLaunchFor` with the loop turning (macOS's `codesign`), which then finds its answer kept. Throws as it does. */
export async function helperLaunchReady(mossHome?: string): Promise<void> {
  try { await pluginBunForStart(mossHome); } catch { throw new Error(HELPER_RUNTIME_MISSING); }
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
    return { os: "windows", spawn: (io) => spawnHelperDirect(binary, io, "win32", windowsHelperEnv(o.env)), copy: (clip) => copyHere(binary, clip, windowsHelperEnv(o.env)) };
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
      copy: async (clip) => {
        // A Wayland desktop takes a copy only from the program the person is at.
        const now = await read();
        if (now?.type !== "x11") throw new Error("the clipboard couldn't be written");
        await copyHere(binary, clip, now.env);
      },
    };
  }
  // The plugin runtime is looked for when the helper is first needed: a missing one makes the start throw, which is said as "unavailable".
  const launch = o.launch ?? (() => helperLaunchFor(o.mossHome));
  const ready = o.launch === undefined ? () => helperLaunchReady(o.mossHome) : undefined;
  return {
    spawn: (io) => spawnHelperProcess(binary, io, launch()),
    ...(ready === undefined ? {} : { ready }),
    grants: () => grantsNow(async () => { await ready?.(); return await outputOf(binary, launch(), ["--grants"]); }),
    guide: (says, before) => openGuide(binary, says, undefined, before),
    copy: (clip) => copyHere(binary, clip),
  };
}
