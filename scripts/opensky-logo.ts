// OpenSky's logo in this repository. Its drawing is OpenSky's own file (waifucave/opensky, assets/logo/drawing.mjs), kept here byte for byte in
// assets/brand/opensky/; this script makes every file from it. Nothing it writes is edited by hand: when the drawing changes there, copy it here
// with its hash, run this, and commit all of it.
//
//   bun scripts/opensky-logo.ts            write the files
//   bun scripts/opensky-logo.ts --check    write nothing; fail if one isn't the drawing's
//
// The icon of the plain line signs (packages/plugin-sdk/src/ui/icons/) is another thing: a list of steps, a menu or a tab keeps `computer-use`.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { difference, framed, icns, macIcon, paint, png, scaled, unicns, unpng, type Picture } from "../assets/brand/opensky/drawing.mjs";

const REPO = join(import.meta.dir, "..");
export const DRAWING = "assets/brand/opensky/drawing.mjs";
/** The SHA-256 of OpenSky's drawing.mjs that is kept here. */
export const DRAWING_SHA256 = "630701ddddeffc4f06ecaf5a4c1a7106bd4cbaa7a0d3a4e6d663675e536a9d16";

/** The logo with its own round corners, painted for `size` pixels. */
const logo = (size: number): Picture => scaled(paint(Math.max(size * 4, 512), size), size);
/** The plugin's picture: the apps show it 16 to 36 points wide (32 to 108 pixels), so its arrow is the one painted for 48 pixels. */
const plugin = (): Picture => scaled(paint(1024, 48), 256);

export const FILES: Readonly<Record<string, (size: number) => Picture>> = {
  // MOSS Screen.app's icon (scripts/bundled-binaries.ts): System Settings' lists, macOS's questions, the Finder, the permission window.
  "assets/brand/opensky/helper.icns": macIcon,
  // The plugin's own picture, on every system it has a plugin for: its page, a session's connectors, and its rows in Settings.
  "plugins/moss/plugins/opensky/assets/icon.png": plugin,
  "plugins/moss/plugins/opensky-browser/assets/icon.png": plugin,
  // Beside what a bot does on a screen, on the iPhone, the iPad and Android (24 and 28 points wide).
  "apps/ios/Packages/MossPhoneKit/Sources/MossPhoneKit/Resources/AgentMarks.xcassets/opensky.imageset/opensky.png": plugin,
  "apps/android/shared/src/main/res/drawable-nodpi/opensky.png": plugin,
  // OpenSky for Chrome and Edge: the toolbar and the browser's lists; the stores want room around the large one (96 of its 128 px).
  "extensions/winter-for-chrome/assets/icons/16.png": () => logo(16),
  "extensions/winter-for-chrome/assets/icons/32.png": () => logo(32),
  "extensions/winter-for-chrome/assets/icons/48.png": () => logo(48),
  "extensions/winter-for-chrome/assets/icons/128.png": () => framed(logo(96), 128),
  // The stores' own pictures (extensions/winter-for-chrome/store/pictures.mjs), never in the package.
  "extensions/winter-for-chrome/store/logo-300.png": () => logo(300),
};

/** What a machine's own way of rounding may change in a picture. */
const NEAR = 3;

/** Why a file isn't the drawing's, or undefined when it is. */
export function wrong(name: string): string | undefined {
  const make = FILES[name]!;
  try {
    const file = readFileSync(join(REPO, name));
    if (!name.endsWith(".icns")) return difference(unpng(file), make(0)) <= NEAR ? undefined : `${name} is another picture`;
    const held = unicns(file), wants = unicns(icns(make));
    if (Object.keys(held).join() !== Object.keys(wants).join()) return `${name} has the sizes ${Object.keys(held).join(", ")}`;
    const other = Object.keys(wants).filter((kind) => difference(held[kind]!, wants[kind]!) > NEAR);
    return other.length === 0 ? undefined : `${name} has another picture in ${other.join(", ")}`;
  } catch (err) {
    return `${name}: ${err instanceof Error ? err.message : String(err)}`;
  }
}

/** The kept drawing's hash. */
export const drawingHash = (): string => createHash("sha256").update(readFileSync(join(REPO, DRAWING))).digest("hex");

if (import.meta.main) {
  if (process.argv.includes("--check")) {
    const problems = [...(drawingHash() === DRAWING_SHA256 ? [] : [`${DRAWING} isn't the one whose hash this script holds`]), ...Object.keys(FILES).flatMap((name) => wrong(name) ?? [])];
    if (problems.length > 0) {
      console.error(`opensky-logo: run bun scripts/opensky-logo.ts:\n  ${problems.join("\n  ")}`);
      process.exit(1);
    }
    console.log(`opensky-logo: ${Object.keys(FILES).length} files are the drawing's`);
  } else {
    for (const [name, make] of Object.entries(FILES)) {
      const bytes = name.endsWith(".icns") ? icns(make) : png(make(0));
      mkdirSync(dirname(join(REPO, name)), { recursive: true });
      writeFileSync(join(REPO, name), bytes);
      console.log(`${name} (${bytes.length} bytes)`);
    }
  }
}
