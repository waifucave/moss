// A picture or rows run over an editor build that is not released yet (picture-craft.yml `web_builds`). The editors MOSS
// downloads on "Get the editor" (Documents, Slides, Video, Motion) have a pinned release address, which such a build does
// not have. scripts/craft/picture-builds.ts puts the checked build in a folder and names it in the runner's copy of the
// plugin's manifest; the run's fresh home then has it as if it had been fetched, before the engine starts.
import { cpSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DOWNLOAD_FILES, DOWNLOAD_STAMP, downloadFolder } from "../../packages/core/src/plugin-downloads/paths";

/** The variable with the folder: `<folder>/<plugin>/<editor>.json` (its declared download) beside `<folder>/<plugin>/<editor>/`. */
export const PLACED_EDITORS = "MOSS_ACCEPTANCE_PLACED_EDITORS";

function filesOf(dir: string, rel = ""): { path: string; size: number }[] {
  return readdirSync(join(dir, rel)).sort().flatMap((name) => {
    const path = rel === "" ? name : `${rel}/${name}`;
    const at = statSync(join(dir, path));
    return at.isDirectory() ? filesOf(dir, path) : [{ path, size: at.size }];
  });
}

/** Puts every build of `from` where the engine of `home` keeps a plugin's downloads. The editors placed. */
export function placeEditors(from: string | undefined, home: string): string[] {
  if (from === undefined || from === "") return [];
  const placed: string[] = [];
  for (const plugin of readdirSync(from).sort()) {
    for (const file of readdirSync(join(from, plugin)).filter((f) => f.endsWith(".json")).sort()) {
      const name = file.slice(0, -".json".length);
      const download = JSON.parse(readFileSync(join(from, plugin, file), "utf8")) as { url: string; sha256: string; size: number; unpack: string };
      const dir = downloadFolder(home, plugin, name, download.sha256);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      cpSync(join(from, plugin, name), join(dir, DOWNLOAD_FILES), { recursive: true, preserveTimestamps: true });
      const files = filesOf(join(dir, DOWNLOAD_FILES));
      writeFileSync(join(dir, DOWNLOAD_STAMP), `${JSON.stringify({ v: 1, name, url: download.url, sha256: download.sha256, size: download.size, unpack: download.unpack, files }, null, 2)}\n`, { mode: 0o600 });
      placed.push(name);
    }
  }
  return placed;
}
