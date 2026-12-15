// The owner's plain neutral theme has no blue: no colour literal a person can see is blue-hued. This reads the source of the
// app, the desktop shell, the shipped plugins and the SDK (tests, galleries, fixtures and generated files aside) and judges
// every colour by its hue, so the next blue is caught too, not just the ones named when this row was written.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const ROOT = join(import.meta.dir, "..", "..", "..");
const ROOTS = ["apps/moss", "apps/desktop", "plugins/moss/plugins", "packages/plugin-sdk"];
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
  "plugins/moss/plugins/conversation/client/styles.css #1981E7": "the card palette (conversation styles.css, one block): the bots' face colour sky, light theme, which a card in a bot's reply wears, as the faces kit has it; inside cards only, never chrome",
  "plugins/moss/plugins/conversation/client/styles.css #4A9CEC": "the card palette (conversation styles.css, one block): the bots' face colour sky, dark theme, which a card in a bot's reply wears, as the faces kit has it; inside cards only, never chrome",
  "plugins/moss/plugins/conversation/client/styles.css #5F70E2": "the card palette (conversation styles.css, one block): the bots' face colour iris, light theme, which a card in a bot's reply wears, as the faces kit has it; inside cards only, never chrome",
  "plugins/moss/plugins/conversation/client/styles.css #6878E4": "the card palette (conversation styles.css, one block): the bots' face colour iris, dark theme, which a card in a bot's reply wears, as the faces kit has it; inside cards only, never chrome",
};

/** A file allowed to hold blues, with the reason. Add a line only with a reason. */
const ALLOWED: Record<string, string> = {
  "plugins/moss/plugins/vrm/src/placeholder/model.ts": "the placeholder character's own artwork (her navy outfit and violet palette), not the app's chrome",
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

/** The blue colour literals on one line: hex (3, 4, 6, 8 digits), rgb()/rgba() and hsl()/hsla() with plain numbers. */
export function blues(line: string): string[] {
  const out: string[] = [];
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
  });
});
