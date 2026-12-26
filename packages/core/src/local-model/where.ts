// Where the local model's parts are. A build carries the engine that runs it as a resources folder of its own, `local-model`, beside the engine's
// `daemon` and the bundled `plugins` (scripts/local-model.ts). An installed engine runs from its copy under the home (`update/engine-copy.ts`), which
// leaves that folder where it is: it is read from the installed app. An AppImage's own folder goes when it closes, so for one the folder is placed in the
// home once. The model itself is in the home (`files.ts`).
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { appRecordsSource } from "../host/world";
import { locateEngineIn } from "../update/engine-copy";
import type { LocalModelFacts } from "./model";

export const LOCAL_MODEL_FOLDER = "local-model";
/** What a staged folder is told by, written last (the agent SDK's stager). */
const MANIFEST = "local-model.json";

/** Where the models are kept, and one of them: in the run folder, which is fenced for every runner. */
export const modelsRoot = (home: string): string => join(home, "run", LOCAL_MODEL_FOLDER);
export const modelFilesOf = (m: Pick<LocalModelFacts, "weights" | "vision">): LocalModelFacts["weights"][] => [m.weights, ...(m.vision === undefined ? [] : [m.vision])];
export const modelFolder = (home: string, m: Pick<LocalModelFacts, "id" | "weights" | "vision">): string =>
  join(modelsRoot(home), `${m.id}-${createHash("sha256").update(modelFilesOf(m).map((f) => f.sha256).join()).digest("hex").slice(0, 12)}`);

/** The folder beside an engine's own folder: `<resources>/local-model`, or `<home>/bin/local-model`. */
export function localModelBeside(enginePath: string): string {
  return join(dirname(dirname(enginePath)), LOCAL_MODEL_FOLDER);
}

/** Where a from-source copy keeps it (scripts/dev-engine.ts): with its other parts, in the engine's own folder. */
export function localModelWithin(enginePath: string): string {
  return join(dirname(enginePath), LOCAL_MODEL_FOLDER);
}

/** The folders that may hold the engine, the likeliest first: this engine's own build, packaged or from source, then the apps installed here. */
export function localModelFolders(home: string, execPath: string = process.execPath, platform: NodeJS.Platform = process.platform): string[] {
  const out = [localModelBeside(execPath), localModelWithin(execPath)];
  for (const program of ["code", "moss"] as const) {
    const app = appRecordsSource(home, existsSync, program);
    const engine = app === undefined ? undefined : locateEngineIn(app.bundlePath, platform);
    if (engine !== undefined) out.push(localModelBeside(engine.binary));
  }
  return [...new Set(out)];
}

/** A model lying in an older folder of ours in the home (an AppImage's, which had it inside) goes to where models are kept, to be checked there as a
 *  download is, instead of going with that folder. */
function keepModel(home: string, folder: string): void {
  let model: LocalModelFacts | undefined;
  try { model = (JSON.parse(readFileSync(join(folder, MANIFEST), "utf8")) as { model?: LocalModelFacts }).model; } catch { return; }
  if (model?.weights === undefined) return;
  const to = modelFolder(home, model);
  for (const f of modelFilesOf(model)) {
    const from = join(folder, "model", f.name);
    if (!existsSync(from) || existsSync(join(to, f.name))) continue;
    mkdirSync(to, { recursive: true, mode: 0o700 });
    renameSync(from, join(to, `${f.name}.part`));
  }
}

/** Places the folder under the home for an app that runs from a folder which goes with it (an AppImage: `app` is a file). The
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
  keepModel(home, to);
  rmSync(to, { recursive: true, force: true });
  renameSync(`${to}.new`, to);
  return true;
}
