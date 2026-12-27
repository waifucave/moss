// OpenSky's logo (scripts/opensky-logo.ts): every file that shows it is made from OpenSky's own drawing.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ICNS, unicns, unpng } from "../assets/brand/opensky/drawing.mjs";
import { DRAWING_SHA256, drawingHash, FILES, wrong } from "./opensky-logo";
import { SCREEN_ICON } from "./bundled-binaries";

const REPO = join(import.meta.dir, "..");

describe("OpenSky's logo", () => {
  test("the drawing is OpenSky's own file, as this repository took it", () => { expect(drawingHash()).toBe(DRAWING_SHA256); });

  for (const name of Object.keys(FILES)) test(`${name} is the drawing's`, () => { expect(wrong(name)).toBeUndefined(); }, 120_000);

  test("MOSS Screen's icon has every size macOS asks for", () => {
    expect(Object.entries(unicns(readFileSync(join(REPO, SCREEN_ICON)))).map(([kind, p]) => [kind, p.width])).toEqual(ICNS.map(([kind, n]) => [kind, n]));
  }, 60_000);

  test("both OpenSky plugins name their picture", () => {
    for (const id of ["opensky", "opensky-browser"]) {
      const folder = join(REPO, "plugins/moss/plugins", id), { icon } = JSON.parse(readFileSync(join(folder, "moss.json"), "utf8")) as { icon: string };
      expect(`plugins/moss/plugins/${id}/${icon}` in FILES).toBe(true);
      expect(unpng(readFileSync(join(folder, icon))).width).toBe(256);
    }
  });
});
