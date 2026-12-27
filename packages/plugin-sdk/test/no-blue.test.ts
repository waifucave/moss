// The owner's plain neutral theme has no blue: no colour literal a person can see is blue-hued. This reads the source of the
// app, the desktop shell, the shipped plugins and the SDK (tests, galleries, fixtures and generated files aside) and judges
// every colour by its hue, so the next blue is caught too, not just the ones named when this row was written.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const ROOT = join(import.meta.dir, "..", "..", "..");
// `plugins` is every shipped plugin: MOSS's own (plugins/moss/plugins), and the top-level ones (alpha, creative, media, mochi-maker, office, preview,
// scene, scene-files, usage-*, vscode). plugins/vscode is MOSS's own small plugin (the editor build it opens is downloaded, never in the tree), so it is judged too.
const ROOTS = ["apps/moss", "apps/desktop", "plugins", "packages/plugin-sdk"];
const EXT = /\.(ts|tsx|css|html|mjs|json|svg)$/;
const SKIP_DIRS = new Set(["node_modules", "test", "tests", "gallery", "fixtures", "generated", "dist", "out", "build", "scripts", "e2e"]);
/** The hue band that reads as blue, in degrees, and the least saturation and spread that counts as a colour. */
const BLUE = { from: 190, to: 250 };
const MIN_SATURATION = 0.15;

/** Galleries are test pictures, not what a person sees. */
const SKIP_FILES = /(^|[\\/])gallery\.tsx$/;

/** Files whose blues are a third party's own brand: the agent plugins' manifests (brand fields), quirks and logos. */
const THIRD_PARTY_BRAND = /^plugins\/moss\/plugins\/agent-[a-z0-9-]+\/(moss\.json|quirks\.json|[^/]+\.svg)$/;
/** One value in one file, with the reason. */
const ALLOWED_VALUES: Record<string, string> = {
  "plugins/moss/plugins/base-theme/theme.json #161A33": "plugin.moss.mark: MOSS's own mark, Night on light (docs/moss-brand.md), kept on the owner's word",
  "plugins/moss/plugins/base-theme/tokens.resolved.json #161A33": "the same plugin.moss.mark, as the generated resolved file holds it (generated from theme.json)",
  "plugins/moss/plugins/base-theme/theme.json #1D5F9E": "the colours of code (2026-12-24, the owner's word): a command's own word and a function's name, light theme; in code only, never chrome",
  "plugins/moss/plugins/base-theme/theme.json #7CBCF8": "the colours of code (2026-12-24, the owner's word): a command's own word and a function's name, dark theme; in code only, never chrome",
  "plugins/moss/plugins/base-theme/tokens.resolved.json #1D5F9E": "the colours of code (2026-12-24, the owner's word): a command's own word and a function's name, light theme (generated from theme.json); in code only, never chrome",
  "plugins/moss/plugins/base-theme/tokens.resolved.json #7CBCF8": "the colours of code (2026-12-24, the owner's word): a command's own word and a function's name, dark theme (generated from theme.json); in code only, never chrome",
  "packages/plugin-sdk/src/sealed-look.ts #1D5F9E": "the colours of code (2026-12-24, the owner's word): a command's own word and a function's name, light theme, on an approval card's command; in code only, never chrome",
  "packages/plugin-sdk/src/sealed-look.ts #7CBCF8": "the colours of code (2026-12-24, the owner's word): a command's own word and a function's name, dark theme, on an approval card's command; in code only, never chrome",
  "apps/moss/src/window/parts.css #1D5F9E": "the colours of code (2026-12-24, the owner's word): a command's own word and a function's name, light theme, in a bot's code block; in code only, never chrome",
  "apps/moss/src/window/parts.css #7CBCF8": "the colours of code (2026-12-24, the owner's word): a command's own word and a function's name, dark theme, in a bot's code block; in code only, never chrome",
  "plugins/moss/plugins/conversation/client/styles.css #1981E7": "the card palette (conversation styles.css, one block): the bots' face colour sky, light theme, which a card in a bot's reply wears, as the faces kit has it; inside cards only, never chrome",
  "plugins/moss/plugins/conversation/client/styles.css #4A9CEC": "the card palette (conversation styles.css, one block): the bots' face colour sky, dark theme, which a card in a bot's reply wears, as the faces kit has it; inside cards only, never chrome",
  "plugins/moss/plugins/conversation/client/styles.css #5F70E2": "the card palette (conversation styles.css, one block): the bots' face colour iris, light theme, which a card in a bot's reply wears, as the faces kit has it; inside cards only, never chrome",
  "plugins/moss/plugins/conversation/client/styles.css #6878E4": "the card palette (conversation styles.css, one block): the bots' face colour iris, dark theme, which a card in a bot's reply wears, as the faces kit has it; inside cards only, never chrome",
  "apps/moss/src/window/window.css #1981E7": "the card palette's sky, light theme, on the bar that marks a chosen bot whose own colour is sky (as the iPhone's); a bot's colour, never chrome",
  "apps/moss/src/window/window.css #4A9CEC": "the card palette's sky, dark theme, on the same bar",
  "apps/moss/src/window/window.css #5F70E2": "the card palette's iris, light theme, on the same bar",
  "apps/moss/src/window/window.css #6878E4": "the card palette's iris, dark theme, on the same bar",
  "apps/moss/src/main/card-colours.ts #1981E7": "the card palette's sky, light theme, on a permission card's yes answers of a bot whose own colour is sky (the owner, 2026-12-24); a bot's colour, never chrome",
  "apps/moss/src/main/card-colours.ts #4A9CEC": "the card palette's sky, dark theme, on a permission card's yes answers of a bot whose own colour is sky (the owner, 2026-12-24); a bot's colour, never chrome",
  "apps/moss/src/main/card-colours.ts #5F70E2": "the card palette's iris, light theme, on a permission card's yes answers of a bot whose own colour is iris (the owner, 2026-12-24); a bot's colour, never chrome",
  "apps/moss/src/main/card-colours.ts #6878E4": "the card palette's iris, dark theme, on a permission card's yes answers of a bot whose own colour is iris (the owner, 2026-12-24); a bot's colour, never chrome",
  "apps/moss/src/window/conversation/bubble.ts #1981E7": "the card palette's sky, under the person's own words and Send with a bot whose own colour is sky (the design of 2026-12-24); a bot's colour, never chrome",
  "apps/moss/src/window/conversation/bubble.ts #5F70E2": "the card palette's iris, the same way",
  "plugins/moss/plugins/opensky/runtime/src/pointer-art.mjs #1767D2": "the arrow and the sign at the top of the screen while a coding session uses an app (the owner, 2026-12-26 and 2026-12-27); drawn by OpenSky over other apps, never in MOSS's own windows",
  "plugins/moss/plugins/opensky/runtime/src/pointer.mjs #1767D2": "the arrow and the sign at the top of the screen while a coding session uses an app (the owner, 2026-12-26 and 2026-12-27); drawn by OpenSky over other apps, never in MOSS's own windows",
  "plugins/moss/plugins/opensky-browser/runtime/src/pointer-art.mjs #1767D2": "the arrow and the sign at the top of the screen while a coding session uses an app (the owner, 2026-12-26 and 2026-12-27); drawn by OpenSky over other apps, never in MOSS's own windows",
  "plugins/moss/plugins/opensky-browser/runtime/src/pointer.mjs #1767D2": "the arrow and the sign at the top of the screen while a coding session uses an app (the owner, 2026-12-26 and 2026-12-27); drawn by OpenSky over other apps, never in MOSS's own windows",
  "apps/moss/mock/cards.ts #5B95E8": "the design's sample data (a dev tool, never shipped): a sample bot's own colour",
  "apps/moss/mock/world.ts #484FF6": "the design's sample data (a dev tool, never shipped): Codex's own mark",
};

/** A file allowed to hold blues, with the reason. Add a line only with a reason. */
const ALLOWED: Record<string, string> = {
  // Alpha, the default bot, wears her own palette (a night-sky navy and violet): a bot's tab is dressed by its bot's theme, and her room, her mood
  // swatches and her art are her look, not MOSS's chrome. Per file, so a new blue elsewhere in her folder is still caught. Whether her palette
  // should follow the neutral theme is the owner's call; until then these are allowed.
  "plugins/alpha/tab/theme.json": "Alpha's own bot theme: the palette her tab wears",
  "plugins/alpha/tab/pane.json": "Alpha's own pane theme: the palette her room panel wears",
  "plugins/alpha/client/room.tsx": "Alpha's room: her own night-sky palette",
  "plugins/alpha/client/controls.tsx": "Alpha's room controls: her own palette, inside her tab",
  "plugins/alpha/client/backdrop.tsx": "Alpha's room backdrop artwork (sky and mist)",
  "plugins/alpha/client/meadow-art.ts": "Alpha's meadow artwork (night sky, pond, hills)",
  "plugins/alpha/server/stage.ts": "Alpha's mood swatches: the character's calm, focused and sad colours",
  "plugins/alpha/assets/pin.svg": "Alpha's pin artwork",
  "plugins/moss/plugins/vrm/src/placeholder/model.ts": "the placeholder character's own artwork (her navy outfit and violet palette), not the app's chrome",
  "packages/plugin-sdk/src/ui/shards/shard-bots.js": "shard-bots SVG generator: each coding session's shard seam spans every hue (owner's design); exemption scoped to the shard's SVG only",
};

function* files(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const path = join(dir, name);
    const st = statSync(path);
    if (st.isDirectory()) yield* files(path);
    else if (EXT.test(name) && !SKIP_FILES.test(name) && !/\.(test|spec)\./.test(name) && !name.endsWith(".d.ts")) yield path;
  }
}

function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  const l = (max + min) / 2;
  if (d === 0) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h * 60, s, l };
}

const isBlue = ({ h, s, l }: { h: number; s: number; l: number }): boolean => s >= MIN_SATURATION && l > 0.02 && l < 0.98 && h >= BLUE.from && h <= BLUE.to;

const UNIT = "(0(?:\\.\\d+)?|1(?:\\.0+)?|\\.\\d+)";
const THREE = `${UNIT}\\s*,\\s*${UNIT}\\s*,\\s*${UNIT}`;
const FLOAT_CALL = new RegExp(`rgba?\\(\\s*${THREE}\\s*(?:,\\s*[\\d.]+\\s*)?\\)`, "g");
const FLOAT_ARRAY = new RegExp(`\\[\\s*${THREE}\\s*(?:,\\s*[\\d.]+\\s*)?\\]`, "g");
/** Every spelling below has one of these in it; most lines have none, and there are some hundred thousand. */
const MAY_HOLD = /[#[]|rgb|hsl/;

/** The blue colour literals on one line: hex (3, 4, 6, 8 digits), rgb()/rgba() and hsl()/hsla() with plain numbers. */
export function blues(line: string): string[] {
  const out: string[] = [];
  if (!MAY_HOLD.test(line)) return out;
  for (const m of line.matchAll(/#([0-9a-fA-F]{3,8})\b/g)) {
    let hex = m[1]!;
    if (![3, 4, 6, 8].includes(hex.length)) continue;
    // A short form with no letter is an issue number in a comment (`#157`), not a colour.
    if (hex.length <= 4 && !/[a-f]/i.test(hex)) continue;
    if (hex.length <= 4) hex = [...hex].map((c) => c + c).join("");
    const n = (i: number) => parseInt(hex.slice(i, i + 2), 16);
    if (isBlue(rgbToHsl(n(0), n(2), n(4)))) out.push(m[0]);
  }
  for (const m of line.matchAll(/rgba?\(\s*(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)[\s,]+(\d+(?:\.\d+)?)/g)) {
    if (isBlue(rgbToHsl(Number(m[1]), Number(m[2]), Number(m[3])))) out.push(m[0] + ")");
  }
  // 0-1 floats, as a canvas or a GPU call takes them: `rgb(0.05, 0.33, 1.0)` (three numbers, each 0 to 1, with a decimal point somewhere:
  // `rgb(0, 0, 1)` is a near-black in CSS and stays one) and `[0.05, 0.33, 1.0]` on a line that names a colour.
  const floatBlue = (m: RegExpMatchArray) => /\./.test(`${m[1]}${m[2]}${m[3]}`) && isBlue(rgbToHsl(Number(m[1]) * 255, Number(m[2]) * 255, Number(m[3]) * 255));
  for (const m of line.matchAll(FLOAT_CALL)) if (floatBlue(m)) out.push(m[0]);
  if (/colou?r|tint|fill|stroke|palette|tail|body|hot\b|ink|glow|rgb|background/i.test(line)) {
    for (const m of line.matchAll(FLOAT_ARRAY)) if (floatBlue(m)) out.push(m[0]);
  }
  for (const m of line.matchAll(/hsla?\(\s*(\d+(?:\.\d+)?)(?:deg)?[\s,]+(\d+(?:\.\d+)?)%[\s,]+(\d+(?:\.\d+)?)%/g)) {
    if (isBlue({ h: Number(m[1]) % 360, s: Number(m[2]) / 100, l: Number(m[3]) / 100 })) out.push(m[0] + ")");
  }
  return out;
}

describe("no blue anywhere a person can see", () => {
  test("the hue judge: blues are caught in every spelling, greys and the violet branch are not", () => {
    expect(blues("color: #2F6FDF")).toEqual(["#2F6FDF"]);
    expect(blues("c: #4180e3 #36f")).toEqual(["#4180e3", "#36f"]);
    expect(blues("c: rgba(13, 84, 255, 0.5)")).toEqual(["rgba(13, 84, 255)"]);
    expect(blues("c: hsl(215 80% 50%)")).toEqual(["hsl(215 80% 50%)"]);
    // 0-1 floats, in a call and in an array beside a colour's name; a violet, a grey, an integer-only call and an array with no colour word are not.
    expect(blues("const a = rgb(0.05, 0.33, 1.0)")).toEqual(["rgb(0.05, 0.33, 1.0)"]);
    expect(blues("tail: [0.16, 0.55, 1.0],")).toEqual(["[0.16, 0.55, 1.0]"]);
    expect(blues("c: rgba(0.1, 0.4, 0.9, 0.5)")).toEqual(["rgba(0.1, 0.4, 0.9, 0.5)"]);
    expect(blues("violet: rgb(0.36, 0.12, 0.92) grey: rgb(0.29, 0.29, 0.29) mint: [0.15, 0.84, 0.7] colour: rgb(0, 0, 1)")).toEqual([]);
    expect(blues("const size = [0.16, 0.55, 1.0];")).toEqual([]);
    expect(blues("c: #F5F5F5 #0A0A0A #00000012 #FFFFFF1F #6F52C4 #B19EDE #C27C00 #FFC747")).toEqual([]);
  });

  test("galleries are skipped on a Windows-style path too", () => {
    expect(SKIP_FILES.test("plugins\\moss\\plugins\\pill\\src\\gallery.tsx")).toBe(true);
    expect(SKIP_FILES.test("plugins/moss/plugins/pill/src/gallery.tsx")).toBe(true);
    expect(SKIP_FILES.test("plugins/moss/plugins/pill/src/mygallery.tsx")).toBe(false);
  });

  test("no source file holds a blue-hued colour literal", () => {
    const found: string[] = [];
    for (const top of ROOTS) {
      for (const path of files(join(ROOT, top))) {
        const rel = relative(ROOT, path).split(sep).join("/");
        const lines = readFileSync(path, "utf8").split("\n");
        lines.forEach((line, i) => {
          for (const hit of blues(line)) if (ALLOWED[rel] === undefined && !THIRD_PARTY_BRAND.test(rel) && ALLOWED_VALUES[`${rel} ${hit.toUpperCase()}`] === undefined) found.push(`${rel}:${i + 1} ${hit}`);
        });
      }
    }
    expect(found).toEqual([]);
    // It judges colours, not the disk: reading the sources takes about a second on a hosted Mac, and took 5.3 once (2026-12-26).
  }, 30_000);
});
