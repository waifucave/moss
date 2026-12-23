// Where the local model's files are. A build carries them as a resources folder of its own, `local-model`, beside the
// engine's `daemon` and the bundled `plugins` (scripts/local-model.ts). An installed engine runs from its copy under the home
// (`update/engine-copy.ts`), which leaves these where they are: more than a gigabyte is read from the installed app, never
// copied. An AppImage's own folder goes when it closes, so for one the files are placed in the home once.
import { cpSync, existsSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { appRecordsSource } from "../host/world";
import { locateEngineIn } from "../update/engine-copy";

export const LOCAL_MODEL_FOLDER = "local-model";
/** What a staged folder is told by, written last (the agent SDK's stager). */
const MANIFEST = "local-model.json";

/** The folder beside an engine's own folder: `<resources>/local-model`, or `<home>/bin/local-model`. */
export function localModelBeside(enginePath: string): string {
  return join(dirname(dirname(enginePath)), LOCAL_MODEL_FOLDER);
}

/** The folders that may hold the files, the likeliest first: this engine's own build, then the apps installed here. */
export function localModelFolders(home: string, execPath: string = process.execPath, platform: NodeJS.Platform = process.platform): string[] {
  const out = [localModelBeside(execPath)];
  for (const program of ["code", "moss"] as const) {
    const app = appRecordsSource(home, existsSync, program);
    const engine = app === undefined ? undefined : locateEngineIn(app.bundlePath, platform);
    if (engine !== undefined) out.push(localModelBeside(engine.binary));
  }
  return [...new Set(out)];
}

/** Places the files under the home for an app that runs from a folder which goes with it (an AppImage: `app` is a file). The
 *  same files already there are left; a new set takes their place whole. Nothing for any other app. */
export function placeLocalModel(home: string, app: string, execPath: string): boolean {
  const from = localModelBeside(execPath);
  const to = join(home, "bin", LOCAL_MODEL_FOLDER);
  const manifest = (dir: string): string | undefined => { try { return readFileSync(join(dir, MANIFEST), "utf8"); } catch { return undefined; } };
  try { if (!statSync(app).isFile()) return false; } catch { return false; }
  const want = manifest(from);
  if (want === undefined || manifest(to) === want) return false;
  rmSync(`${to}.new`, { recursive: true, force: true });
  cpSync(from, `${to}.new`, { recursive: true, verbatimSymlinks: true });
  rmSync(to, { recursive: true, force: true });
  renameSync(`${to}.new`, to);
  return true;
}
