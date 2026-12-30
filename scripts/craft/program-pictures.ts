// What the pinned programs of Documents, Slides and Photo draw on this computer: one line of Japanese and emoji each, kept as a
// picture. Without --own-faces it is drawn as on a person's computer, whose own colour emoji may come first; with it (Linux, once
// the runner's fonts are aside) with the faces the programs carry, as program-check.ts checks them.
//
//   bun scripts/craft/program-pictures.ts <target> <out folder> [--own-faces]
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { hostShipTarget } from "../../packages/core/src/registry/ship";
import { BUILD_FILE, fetchDeclared, parseBuildFile } from "../release/plugin-staging";
import { checkDrawing, pixelsOf } from "./program-check";

if (import.meta.main) {
  const [target, out] = process.argv.slice(2), own = process.argv.includes("--own-faces");
  if (process.env.GITHUB_ACTIONS !== "true" || !out || target !== hostShipTarget()) throw new Error("Expected the requested GitHub runner and a folder");
  const pictures = resolve(out, own ? "own-faces" : "as-it-is");
  for (const [plugin, editor] of [["office", "wordcraft"], ["office", "deckcraft"], ["creative", "photocraft"]] as const) {
    const unit = resolve(import.meta.dir, "../../plugins", plugin);
    const pin = parseBuildFile(readFileSync(join(unit, BUILD_FILE), "utf8"), plugin).fetch[target!]?.find((x) => x.into === `editors/${editor}-cli`);
    if (!pin) throw new Error(`No program of ${editor} for ${target}`);
    const dir = await fetchDeclared(unit, pin);
    // The questions about an emoji no face has are for the programs' own faces alone.
    checkDrawing(editor, join(dir, `${editor}-cli${process.platform === "win32" ? ".exe" : ""}`), console.log, { pictures, ...(own ? {} : { platform: "darwin" as const }) });
    console.log(`[pictures] ${target} ${editor} ${own ? "own faces" : "as it is"}: ${pixelsOf(readFileSync(join(pictures, `${editor}.png`)))}`);
  }
}
