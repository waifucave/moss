// The local model's engine for a dev copy (scripts/dev-copy.ts): the same pinned file, checked by the same function as a release's (scripts/local-model.ts), its
// download kept in the dev build's own cache. dev-engine.ts runs this in the checkout it builds, so the pin is that commit's, then signs what it staged.
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { LOCAL_ENGINE } from "../packages/core/src/local-model/stage";
import { hostTarget } from "./build-daemon";
import { stageLocalModel } from "./local-model";

/** Ends with this when there is nothing staged and the copy goes on without it; its last line says why. */
export const NOT_STAGED = 3;

/** Stages it into `dir`. A download that didn't arrive (no network, the host down) leaves nothing there and says why; a file that isn't the pinned one is refused
 *  outright, as the plugins' pinned downloads are (dev-plugin-stage.ts). */
export async function stageDevLocalModel(dir: string, cache: string, log: (line: string) => void, stage: typeof stageLocalModel = stageLocalModel): Promise<string | undefined> {
  rmSync(dir, { recursive: true, force: true });
  const target = hostTarget();
  if (target === undefined) return "there is no engine for this computer";
  try {
    return (await stage(dir, target, log, { ...process.env, MOSS_LOCAL_MODEL_CACHE: cache })) ? undefined : "it was left out";
  } catch (err) {
    rmSync(dir, { recursive: true, force: true });
    const why = (err as Error).message;
    // The archive has its name in the cache only once it is whole and right: a fault after that is the build's own.
    if (/is not the pinned file|is larger than its pin says/.test(why) || existsSync(join(cache, LOCAL_ENGINE.archives[target].name))) throw err;
    return `its engine couldn't be downloaded (${why})`;
  }
}

if (import.meta.main) {
  const [dir, cache] = process.argv.slice(2);
  if (dir === undefined || cache === undefined) throw new Error("usage: dev-local-model.ts <folder> <cache>");
  const without = await stageDevLocalModel(dir, cache, (line) => console.log(line));
  if (without !== undefined) { console.log(without); process.exit(NOT_STAGED); }
}
