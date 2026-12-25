// The pure parts of the Craft editors' picture job (craft-pictures.ts, `.github/workflows/picture-craft.yml`): which editors there are
// and how each is reached, the file names, the window widths, the blank-picture check and the artifact's index. Nothing here starts an
// app, so a test can run it (craft-pictures-lib.test.ts).
import { readPng } from "./ui-steps";

/** The three plugins that bring the nine Craft-based editor panels. */
export type CraftPlugin = "office" | "creative" | "media";
/** The other built-in plugins that draw a panel. */
export type OtherPlugin = "mochi-maker" | "vscode" | "scene" | "preview";

/** How one editor's document is opened so the editor is not empty. */
export type OpenKind = "office" | "creative" | "library" | "video" | "motion" | "none";

export interface EditorSpec {
  /** The picture name's first part, and the `editors` input's word. */
  key: string;
  plugin: CraftPlugin | OtherPlugin;
  /** The panel's title in the panel bar (the Other panels menu names it the same). */
  title: string;
  /** The panel's key in its plugin's manifest (`<plugin>#<panelKey>`). */
  panelKey: string;
  /** The editor's own name: the value of the panel root's `data-<plugin>-panel` and the manifest's download name ("" for a panel that is no Craft editor). */
  app: string;
  open: OpenKind;
  /** How the panel says it is ready: a Craft editor's `data-<plugin>-state`, or the plugin's own markers (see craft-pictures.ts `readyOf`). */
  ready: "craft" | "mochi" | "vscode" | "scene" | "preview";
  /** The only system the panel can show anything on (`darwin`): elsewhere its honest state is pictured and measured. */
  system?: "darwin";
  /** What the plugin is called in the index (the Craft editors: the editor's own name). */
  label?: string;
}

/** The nine Craft editors, in the order the pictures are taken. */
export const EDITORS: readonly EditorSpec[] = [
  { key: "documents", plugin: "office", title: "Documents", panelKey: "documents", app: "wordcraft", open: "office", ready: "craft" },
  { key: "sheets", plugin: "office", title: "Sheets", panelKey: "sheets", app: "gridcraft", open: "office", ready: "craft" },
  { key: "slides", plugin: "office", title: "Slides", panelKey: "slides", app: "deckcraft", open: "office", ready: "craft" },
  { key: "vector", plugin: "creative", title: "Vector", panelKey: "vector", app: "vectorcraft", open: "creative", ready: "craft" },
  { key: "pdf", plugin: "creative", title: "PDF", panelKey: "pdf", app: "pdfcraft", open: "creative", ready: "craft" },
  { key: "design", plugin: "creative", title: "Design", panelKey: "design", app: "figcraft", open: "creative", ready: "craft" },
  { key: "photos", plugin: "creative", title: "Photo library", panelKey: "photos", app: "lightcraft", open: "library", ready: "craft" },
  { key: "video", plugin: "media", title: "Video", panelKey: "video", app: "filmcraft", open: "video", ready: "craft" },
  { key: "motion", plugin: "media", title: "Motion", panelKey: "motion", app: "effectcraft", open: "motion", ready: "craft" },
];

/** The other panels the job pictures and measures: Mochi Maker, MOSS Editor, the 3D panel (with its 3D files buttons: scene and scene-files)
 *  and Device preview (a macOS tool: elsewhere its honest state is the picture). They open on their own, with no document of the job's. */
export const OTHER_PANELS: readonly EditorSpec[] = [
  { key: "mochi", plugin: "mochi-maker", title: "Mochi Maker", panelKey: "mochi-maker", app: "", open: "none", ready: "mochi", label: "Mochi Maker" },
  { key: "vscode", plugin: "vscode", title: "MOSS Editor", panelKey: "vscode", app: "", open: "none", ready: "vscode", label: "MOSS Editor" },
  { key: "scene", plugin: "scene", title: "3D", panelKey: "scene", app: "", open: "none", ready: "scene", label: "3D (with the 3D files buttons)" },
  { key: "preview", plugin: "preview", title: "Device preview", panelKey: "preview", app: "", open: "none", ready: "preview", system: "darwin", label: "Device preview" },
];

/** Every panel the job knows: the nine Craft editors, then the others. */
export const ALL_PANELS: readonly EditorSpec[] = [...EDITORS, ...OTHER_PANELS];

/** An editor with no released build yet: pictured only when it is named, over a craft-build run of the same commit (`web_builds`). */
export const UNRELEASED: readonly EditorSpec[] = [
  { key: "photo", plugin: "creative", title: "Photo", panelKey: "photo", app: "photocraft", open: "creative", ready: "craft" },
];

/** The `editors` input: a comma list of keys, empty or `all` for every panel. Throws on a word that is no panel. */
export function parseEditors(input: string | undefined): EditorSpec[] {
  const words = (input ?? "").split(",").map((w) => w.trim().toLowerCase()).filter((w) => w !== "");
  if (words.length === 0 || words.includes("all")) return [...ALL_PANELS];
  const known = [...ALL_PANELS, ...UNRELEASED];
  const bad = words.filter((w) => !known.some((e) => e.key === w));
  if (bad.length > 0) throw new Error(`no panel named ${bad.join(", ")} (the panels are ${known.map((e) => e.key).join(", ")})`);
  return known.filter((e) => words.includes(e.key));
}

/** The selectors of an editor panel: its view in the window, and its root, state, button and name in the plugin's frame. */
export function selectorsOf(e: EditorSpec): { view: string; root: string; stateAttr: string; primary: string; name: string; dirty: string } {
  return {
    view: `[data-view="${e.plugin}#${e.panelKey}"]`,
    root: `[data-${e.plugin}-panel=${e.app}]`,
    stateAttr: `data-${e.plugin}-state`,
    primary: `button.${e.plugin}__primary`,
    name: `.${e.plugin}__name`,
    dirty: `[data-${e.plugin}-dirty]`,
  };
}

export type Scheme = "light" | "dark";
export const SCHEMES: readonly Scheme[] = ["light", "dark"];

/** The panel layouts. `full` is the panel at its full size, by its own button (the Files panel closed). `drawer` is the drawer's default (shell styles.css `.cl-window[data-panel-mode="drawer"] .cl-window__panel`, 460 px);
 *  `column` is whatever the column layout gives at the window's width (`minmax(360px, 2fr) minmax(0, 3fr)`). */
export type Width = "drawer" | "column" | "full";
export const DRAWER_WIDTH = 460;
/** The window the pictures are taken in (content size, CSS pixels); the column layout's picture is taken here as it stands. */
export const WINDOW = { width: 1440, height: 900 } as const;
/** How near the panel's measured width must come to the asked one (a pixel or two of rounding and a border). */
export const WIDTH_TOLERANCE = 3;

/** The window width that should give the panel `target` px: the width now, moved by what the panel is off by. In the column layout the
 *  panel is three fifths of the room, and the main column holds at its 360 px minimum when the room is small, so the panel moves by
 *  between 0.6 and 1 of the window's change: a few corrections land it. Never below `min` (the window's own smallest). */
export function nextWindowWidth(current: number, measured: number, target: number, min = 700): number {
  return Math.max(min, Math.round(current + (target - measured)));
}

/** Whether a measured panel width is near enough the asked one. */
export const widthReached = (measured: number, target: number): boolean => Math.abs(measured - target) <= WIDTH_TOLERANCE;

/** `<panel>-<width>-<light|dark>.png`: `documents-460-light.png`, `sheets-column-dark.png`, `vector-full-light.png`, `files-column-light.png`. */
export function pictureName(panel: string, width: Width, scheme: Scheme): string {
  return `${panel}-${width === "drawer" ? String(DRAWER_WIDTH) : width}-${scheme}.png`;
}

/** Every picture a full run makes: each panel x 3 layouts x 2 schemes, and the Files panel alone once per scheme. */
export function expectedPictures(editors: readonly EditorSpec[], withFiles = true): string[] {
  const names: string[] = [];
  for (const e of editors) for (const w of ["drawer", "column", "full"] as const) for (const s of SCHEMES) names.push(pictureName(e.key, w, s));
  if (withFiles) for (const s of SCHEMES) names.push(pictureName("files", "column", s));
  return names;
}

/** The pixel size a PNG's header says; undefined when it is no PNG. */
export function pngSize(png: Uint8Array): { width: number; height: number } | undefined {
  const b = Buffer.from(png.buffer, png.byteOffset, png.byteLength);
  if (b.length < 24 || b[0] !== 0x89 || b.toString("latin1", 1, 4) !== "PNG") return undefined;
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}

/** What share of a picture's pixels the most common colour holds, and how many colours hold at least `minShare` of the picture. */
export function colourSpread(png: Uint8Array, minShare = 0.001): { top: number; colours: number; width: number; height: number } {
  const { width, height, bpp, rows } = readPng(Buffer.from(png.buffer, png.byteOffset, png.byteLength));
  const counts = new Map<number, number>();
  for (const line of rows) {
    for (let x = 0; x < width; x++) {
      const o = x * bpp;
      // The channels' top four bits: a smooth edge or a faint gradient does not make a flat fill look drawn.
      const key = ((line[o]! >> 4) << 8) | ((line[o + 1]! >> 4) << 4) | (line[o + 2]! >> 4);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  const total = width * height;
  let top = 0;
  let colours = 0;
  for (const n of counts.values()) {
    top = Math.max(top, n);
    if (n / total >= minShare) colours++;
  }
  return { top: total === 0 ? 1 : top / total, colours, width, height };
}

/** A picture that is (near) one colour: the most common colour holds 99.5 % of it or more and fewer than 4 colours each hold a thousandth (a mostly white window with text and a list is not).
 *  A whole MOSS window with an editor in it is never that. Says why in `reason`. */
export function blankPicture(png: Uint8Array): { blank: boolean; reason: string } {
  const s = colourSpread(png);
  const blank = s.top >= 0.995 && s.colours < 4;
  return { blank, reason: `${s.width}x${s.height}, the commonest colour holds ${(s.top * 100).toFixed(1)}%, ${s.colours} colours each hold 0.1% or more` };
}

/** A box of a picture in its own pixels. */
export interface Box { x: number; y: number; w: number; h: number }

const hex2 = (n: number) => n.toString(16).padStart(2, "0").toUpperCase();

/** Whether a colour reads as blue: a hue between cyan and violet with some saturation (HSV), as docs/brand.md's rule 2 counts it. */
export function blueHued(r: number, g: number, b: number): boolean {
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (max === 0 || d / max < 0.15 || d < 15) return false;
  const hue = max === r ? 60 * (((g - b) / d) % 6) : max === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4);
  const h = (hue + 360) % 360;
  return h >= 185 && h <= 265;
}

/** A colour with a hue of its own, not a grey: an accent, a fill, a chart's ink. */
export function tinted(r: number, g: number, b: number): boolean {
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  return max > 0 && d >= 30 && d / max >= 0.25;
}

/** What a box of a picture is drawn in: its commonest colours with their shares (`#RRGGBB`), the share of blue-hued pixels,
 *  the commonest colours with a hue (`tinted`), and the share of each `watch` colour (within `tolerance` on each channel). */
export function boxColours(png: Uint8Array, box: Box, watch: readonly string[] = [], top = 6, tolerance = 3): { top: [string, number][]; blue: number; tinted: [string, number][]; watched: Record<string, number> } {
  const { width, height, bpp, rows } = readPng(Buffer.from(png.buffer, png.byteOffset, png.byteLength));
  const x0 = Math.max(0, Math.floor(box.x)), x1 = Math.min(width, Math.ceil(box.x + box.w));
  const y0 = Math.max(0, Math.floor(box.y)), y1 = Math.min(height, Math.ceil(box.y + box.h));
  const want = watch.map((h) => [h, parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)] as const);
  const counts = new Map<number, number>();
  const hued = new Map<number, number>();
  const hits = new Map<string, number>();
  let blue = 0;
  let total = 0;
  for (let y = y0; y < y1; y++) {
    const line = rows[y]!;
    for (let x = x0; x < x1; x++) {
      const o = x * bpp;
      const r = line[o]!, g = line[o + 1]!, b = line[o + 2]!;
      total++;
      counts.set((r << 16) | (g << 8) | b, (counts.get((r << 16) | (g << 8) | b) ?? 0) + 1);
      if (blueHued(r, g, b)) blue++;
      if (tinted(r, g, b)) { const k = (r << 16) | (g << 8) | b; hued.set(k, (hued.get(k) ?? 0) + 1); }
      for (const [h, wr, wg, wb] of want) if (Math.abs(r - wr) <= tolerance && Math.abs(g - wg) <= tolerance && Math.abs(b - wb) <= tolerance) hits.set(h, (hits.get(h) ?? 0) + 1);
    }
  }
  const share = (n: number) => (total === 0 ? 0 : Math.round((n / total) * 1000) / 1000);
  const list = (m: Map<number, number>, k: number) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, k).map(([c, n]) => [`#${hex2(c >> 16)}${hex2((c >> 8) & 255)}${hex2(c & 255)}`, share(n)] as [string, number]);
  const topList = list(counts, top);
  return { top: topList, blue: share(blue), tinted: list(hued, 5), watched: Object.fromEntries(watch.map((h) => [h, share(hits.get(h) ?? 0)])) };
}

/** The version in a download's title (`WordCraft 0.21.0 (word processor)`), else the whole title. */
export function versionOf(title: string): string {
  return /\b(\d+\.\d+\.\d+(?:[-+][\w.]+)?)\b/.exec(title)?.[1] ?? title;
}

export interface PictureLine {
  file: string;
  panel: string;
  width: string;
  scheme: Scheme;
  /** The editor's version, or `MOSS` for the Files panel. */
  version: string;
  /** The panel's measured width in px, the window's content width, and the picture's size. */
  panelWidth?: number;
  window?: string;
  size?: string;
}

/** The artifact's index.md: each picture with the editor's version, and what each editor's run said. */
export function indexMarkdown(o: { when: string; ref: string; os?: string; measures?: readonly Measure[]; windowSize: string; lines: readonly PictureLine[]; editors: readonly { key: string; title: string; version: string; source: string; note: string }[]; problems: readonly string[] }): string {
  const out: string[] = [];
  out.push("# Craft editor pictures", "");
  out.push(`Taken ${o.when} from ${o.ref}. The window is ${o.windowSize} (content size); each picture is the whole MOSS window, captured by the app's own capture, with the Files panel and the editor's panel open.`);
  out.push("Widths: `460` is the drawer's default panel width; `column` is the column layout's width at the window's full size, the Files panel and the panel one above the other; `full` is the panel at its full size, by its own button (the Files panel closed). Appearance is the app's own Theme setting (light or dark).", "");
  if (o.os !== undefined) out.push(`System: ${o.os}.`, "");
  if (o.measures !== undefined && o.measures.length > 0) out.push("## Measures", "", measuresMarkdown(o.measures), "");
  out.push("## Panels", "", "| key | panel | version | files from | note |", "|---|---|---|---|---|");
  for (const e of o.editors) out.push(`| ${e.key} | ${e.title} | ${e.version} | ${e.source} | ${e.note.replace(/\|/g, "/")} |`);
  out.push("", "## Pictures", "", "| file | panel | width | appearance | version | panel px | window | picture |", "|---|---|---|---|---|---|---|---|");
  for (const l of o.lines) out.push(`| ${l.file} | ${l.panel} | ${l.width} | ${l.scheme} | ${l.version} | ${l.panelWidth ?? ""} | ${l.window ?? ""} | ${l.size ?? ""} |`);
  out.push("", "## Problems", "");
  if (o.problems.length === 0) out.push("none");
  else for (const p of o.problems) out.push(`- ${p}`);
  out.push("");
  return out.join("\n");
}

/** One panel's measures: how long its first open took (from the press that opens it to the plugin's frame answering ready) and its second
 *  (warm), and whether the first open went to the network or asked the person for anything. */
export interface Measure {
  key: string;
  panel: string;
  plugin: string;
  os: string;
  status: "opened" | "did not open";
  /** Why a panel did not open (the plugin's own words), or what honest state it showed. */
  reason: string;
  firstMs?: number;
  /** What the first open counted: a download of the engine's, or a start only. */
  firstIncludes: string;
  warmMs?: number;
  network: "yes" | "no";
  networkWhat: string;
  asked: "yes" | "no";
  askedWhat: string;
  /** Mean lightness (0 to 1) of the panel's own region in the light and in the dark appearance, and whether light is clearly lighter. */
  theme?: { light: number; dark: number; follows: boolean };
  /** The share of strongly saturated pixels in the panel's top strip (its own toolbar), light and dark. */
  accent?: { light: number; dark: number };
  /** Other facts the job read (a library's count, and the like). */
  facts: string[];
}

/** The margin by which light must be lighter than dark to count as following the theme. */
export const THEME_MARGIN = 0.1;
/** A panel whose light appearance is this dark or darker, or whose dark appearance is this light or lighter, is flagged. */
export const DARK_IN_LIGHT = 0.5;
export const LIGHT_IN_DARK = 0.6;
export const themeFollows = (light: number, dark: number): boolean => light - dark >= THEME_MARGIN;
/** A strip's saturated share above this flags an accent of the panel's own (MOSS is neutral). */
export const ACCENT_FLAG = 0.04;

/** A rectangle in the window's CSS pixels. */
export interface Rect { x: number; y: number; width: number; height: number }

/** Whether CSS point (x, y) is inside one of the rectangles. */
const insideAny = (x: number, y: number, rects: readonly Rect[]): boolean => rects.some((r) => x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height);

/** The mean lightness (relative luminance, 0 to 1) and the share of strongly saturated pixels (saturation 0.5 or more, not near black) in a
 *  rectangle of a picture; `scale` is the picture's pixels per CSS pixel. `skip`: rectangles left out of both measures (only an editor's
 *  code text, whose syntax colours are the file's content). Reads pixels only, never text. */
export function regionStats(png: Uint8Array, rect: Rect, scale: number, skip: readonly Rect[] = []): { lightness: number; saturated: number; pixels: number } {
  const { width, height, bpp, rows } = readPng(Buffer.from(png.buffer, png.byteOffset, png.byteLength));
  const x0 = Math.max(0, Math.floor(rect.x * scale)), y0 = Math.max(0, Math.floor(rect.y * scale));
  const x1 = Math.min(width, Math.ceil((rect.x + rect.width) * scale)), y1 = Math.min(height, Math.ceil((rect.y + rect.height) * scale));
  let n = 0, lum = 0, sat = 0;
  for (let y = y0; y < y1; y++) {
    const line = rows[y]!;
    for (let x = x0; x < x1; x++) {
      if (skip.length > 0 && insideAny(x / scale, y / scale, skip)) continue;
      const o = x * bpp;
      const r = line[o]! / 255, g = line[o + 1]! / 255, b = line[o + 2]! / 255;
      const max = Math.max(r, g, b), min = Math.min(r, g, b);
      lum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
      if (max >= 0.25 && (max - min) / max >= 0.5) sat++;
      n++;
    }
  }
  return n === 0 ? { lightness: 0, saturated: 0, pixels: 0 } : { lightness: lum / n, saturated: sat / n, pixels: n };
}

/** MOSS's own window (its left column, else its top bar), read in a picture: below this it is dark, above `SHELL_LIGHT` light. MOSS's
 *  light fills are near white (lightness about 0.9 and up) and its dark ones near black (about 0.02): a mix in between is neither. */
export const SHELL_DARK = 0.3;
export const SHELL_LIGHT = 0.7;
export function shellAppearance(lightness: number): Scheme | "unclear" {
  return lightness <= SHELL_DARK ? "dark" : lightness >= SHELL_LIGHT ? "light" : "unclear";
}
/** The job's failure when a picture of MOSS's window is not in the appearance it was taken for; undefined when it is. */
export function appearanceProblem(picture: string, asked: Scheme, lightness: number): string | undefined {
  const seen = shellAppearance(lightness);
  return seen === asked ? undefined : `${picture}: MOSS's window is ${seen === "unclear" ? "neither light nor dark" : seen} (lightness ${lightness.toFixed(3)}), not ${asked}`;
}

/** One line of text found in a strip of a picture (CSS pixels): where it is, how much ink it holds (the summed darkness of its
 *  pixels, in CSS px²) and how far its upper half sits right of its lower half (italic leans right; upright text barely moves). */
/** One line of text: its top and bottom (CSS px), its ink (summed darkness per CSS px²) and its slant (horizontal shift per
 *  its edges' mean tilt: near 0 upright, clearly above 0 for an italic face). */
export interface InkLine { top: number; bottom: number; ink: number; lean: number }

/** The lines of text in `rect` (a cell column), top to bottom: dark words on the light grid, light ones on the dark grid. A pixel row
 *  belongs to a line when any pixel in it is more than half ink; rows up to `gap` device pixels apart join one line (an i's dot).
 *  Gridlines and fills are closer to the ground and add nothing. */
export function inkLines(png: Uint8Array, rect: Rect, scale: number, gap = 2): InkLine[] {
  const { width, height, bpp, rows } = readPng(Buffer.from(png.buffer, png.byteOffset, png.byteLength));
  const x0 = Math.max(0, Math.floor(rect.x * scale)), y0 = Math.max(0, Math.floor(rect.y * scale));
  const x1 = Math.min(width, Math.ceil((rect.x + rect.width) * scale)), y1 = Math.min(height, Math.ceil((rect.y + rect.height) * scale));
  const lumAt = (line: Uint8Array, x: number) => { const o = x * bpp; return (0.2126 * line[o]! + 0.7152 * line[o + 1]! + 0.0722 * line[o + 2]!) / 255; };
  // The ground is most of the strip: its mean says which way the ink goes.
  let sum = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) sum += lumAt(rows[y]!, x);
  const darkGround = sum / Math.max(1, (y1 - y0) * (x1 - x0)) < 0.5;
  const inkAt = (line: Uint8Array, x: number) => (darkGround ? lumAt(line, x) : 1 - lumAt(line, x));
  const dark: boolean[] = [];
  for (let y = y0; y < y1; y++) { let any = false; const line = rows[y]!; for (let x = x0; x < x1 && !any; x++) any = inkAt(line, x) > 0.5; dark.push(any); }
  const spans: [number, number][] = [];
  for (let i = 0; i < dark.length; i++) {
    if (!dark[i]) continue;
    const last = spans.at(-1);
    if (last !== undefined && i - last[1] <= gap + 1) last[1] = i; else spans.push([i, i]);
  }
  return spans.map(([a, b]) => {
    const mid = (a + b) / 2;
    let ink = 0;
    for (let i = a; i <= b; i++) {
      const line = rows[y0 + i]!;
      for (let x = x0; x < x1; x++) {
        const d = inkAt(line, x);
        if (d < 0.25) continue;
        ink += d;
      }
    }
    // The slant, from the strokes' edges: where a pixel sits on a near-upright edge (a strong left-right change in
    // lightness), the up-down change beside it says how far the edge tilts (Sobel gradients, gy / gx, weighted by gx²).
    // Upright text averages near 0, an italic face clearly above it, whatever its letters.
    const L = (x: number, i: number) => lumAt(rows[y0 + i]!, x);
    let num = 0, den = 0;
    for (let i = a + 1; i < b; i++) {
      for (let x = Math.max(x0, 1); x < Math.min(x1, width - 1); x++) {
        const gx = L(x + 1, i - 1) + 2 * L(x + 1, i) + L(x + 1, i + 1) - L(x - 1, i - 1) - 2 * L(x - 1, i) - L(x - 1, i + 1);
        const gy = L(x - 1, i + 1) + 2 * L(x, i + 1) + L(x + 1, i + 1) - L(x - 1, i - 1) - 2 * L(x, i - 1) - L(x + 1, i - 1);
        if (Math.abs(gx) < 0.5 || Math.abs(gy) > Math.abs(gx)) continue;
        num += gx * gx * (gy / gx);
        den += gx * gx;
      }
    }
    const lean = den > 0 ? num / den : 0;
    return { top: (y0 + a) / scale, bottom: (y0 + b + 1) / scale, ink: ink / (scale * scale), lean };
  });
}

/** Bold must hold clearly more ink than the same words upright and regular, and italic must lean clearly more. */
export const BOLD_INK_RATIO = 1.2;
export const ITALIC_LEAN = 0.03;
/** What is wrong with four lines of the same words drawn regular, bold, italic and bold italic (the fixture's sample rows), one line each. */
export function weightProblems(lines: readonly InkLine[]): string[] {
  if (lines.length < 4) return [`only ${lines.length} line(s) of text were found where the four style samples are`];
  const [regular, bold, italic, boldItalic] = lines.slice(-4) as [InkLine, InkLine, InkLine, InkLine];
  const out: string[] = [];
  const r = (x: number) => x.toFixed(2);
  if (bold.ink < regular.ink * BOLD_INK_RATIO) out.push(`bold is drawn with ${r(bold.ink / regular.ink)}x the ink of regular, not ${BOLD_INK_RATIO}x or more`);
  if (boldItalic.ink < italic.ink * BOLD_INK_RATIO) out.push(`bold italic is drawn with ${r(boldItalic.ink / italic.ink)}x the ink of italic, not ${BOLD_INK_RATIO}x or more`);
  if (italic.lean - regular.lean < ITALIC_LEAN) out.push(`italic slants ${r(italic.lean - regular.lean)} more than regular, not ${ITALIC_LEAN} or more`);
  if (boldItalic.lean - bold.lean < ITALIC_LEAN) out.push(`bold italic slants ${r(boldItalic.lean - bold.lean)} more than bold, not ${ITALIC_LEAN} or more`);
  return out;
}

/** The measures as a table for index.md. */
export function measuresMarkdown(rows: readonly Measure[]): string {
  const out = ["| panel | opened | first open (ms) | the first open counted | warm open (ms) | network on first open | asked the person | lightness light / dark | follows the theme | saturated share, top strip (light / dark) | other facts |", "|---|---|---|---|---|---|---|---|---|---|---|"];
  for (const m of rows) {
    const opened = m.status === "opened" ? `yes${m.reason !== "" ? ` (${m.reason})` : ""}` : `did not open: ${m.reason}`;
    out.push(`| ${m.panel} | ${opened.replace(/\|/g, "/")} | ${m.firstMs ?? ""} | ${m.firstIncludes} | ${m.warmMs ?? ""} | ${m.network}${m.networkWhat !== "" ? `: ${m.networkWhat}` : ""} | ${m.asked}${m.askedWhat !== "" ? `: ${m.askedWhat}` : ""} | ${m.theme === undefined ? "" : `${m.theme.light.toFixed(2)} / ${m.theme.dark.toFixed(2)}`} | ${m.theme === undefined ? "" : [m.theme.follows ? "yes" : "NO: light is not clearly lighter than dark", m.theme.light < DARK_IN_LIGHT ? "DARK IN LIGHT" : "", m.theme.dark > LIGHT_IN_DARK ? "LIGHT IN DARK" : ""].filter((x) => x !== "").join("; ").replace(/^yes; /, "yes, but ")} | ${m.accent === undefined ? "" : `${(m.accent.light * 100).toFixed(1)}% / ${(m.accent.dark * 100).toFixed(1)}%${Math.max(m.accent.light, m.accent.dark) >= ACCENT_FLAG ? " ACCENT" : ""}`} | ${m.facts.join("; ").replace(/\|/g, "/")} |`.replace(/\n/g, " "));
  }
  return out.join("\n");
}

/** Resource addresses a page loaded that left the computer: the host of each http(s) address that is not this computer's own. */
export function outsideHosts(urls: readonly string[]): string[] {
  const hosts = new Set<string>();
  for (const u of urls) {
    let url: URL;
    try { url = new URL(u); } catch { continue; }
    if (url.protocol !== "http:" && url.protocol !== "https:") continue;
    const h = url.hostname;
    if (h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1" || h.endsWith(".localhost")) continue;
    hosts.add(h);
  }
  return [...hosts].sort();
}

/** The systems the job runs on, and the runner each is. */
export const SYSTEMS = ["linux", "windows", "macos"] as const;
export type System = (typeof SYSTEMS)[number];
export const parseSystem = (v: string | undefined): System => {
  const w = (v ?? "").trim().toLowerCase();
  if (w === "") return "linux";
  if ((SYSTEMS as readonly string[]).includes(w)) return w as System;
  throw new Error(`no system named ${w} (linux, windows or macos)`);
};
export const systemOfPlatform = (p: NodeJS.Platform = process.platform): System => (p === "win32" ? "windows" : p === "darwin" ? "macos" : "linux");
/** Whether a panel can show anything here (Device preview is a macOS tool). */
export const panelHere = (e: EditorSpec, sys: System): boolean => e.system === undefined || (e.system === "darwin" && sys === "macos");

// ---- Design's new-text evidence (no assertion: the numbers go to the measures) ----

/** WCAG contrast ratio of two `#RRGGBB` colours (1 to 21), rounded to two places. */
export function contrastRatio(a: string, b: string): number {
  const lum = (hex: string): number => {
    const ch = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
}

/** The first solid colour in a Design node's JSON, as `#RRGGBB`: a hex string, or an `{r, g, b}` of 0..1 (or 0..255) channels. */
export function firstFillHex(text: string): string | undefined {
  const hex = /"#([0-9a-fA-F]{6})(?:[0-9a-fA-F]{2})?"/.exec(text);
  if (hex !== null) return `#${hex[1]!.toUpperCase()}`;
  const rgb = /"r"\s*:\s*([\d.]+)\s*,\s*"g"\s*:\s*([\d.]+)\s*,\s*"b"\s*:\s*([\d.]+)/.exec(text);
  if (rgb === null) return undefined;
  const ch = [rgb[1], rgb[2], rgb[3]].map(Number);
  const scale = ch.every((c) => c <= 1) ? 255 : 1;
  return `#${ch.map((c) => hex2(Math.round(c * scale))).join("")}`;
}

/** The commonest fully opaque colour of a PNG (an exported text layer: its fill, not the anti-aliased edges), as `#RRGGBB`. */
export function commonestOpaque(png: Uint8Array): string | undefined {
  const { width, height, bpp, rows } = readPng(Buffer.from(png.buffer, png.byteOffset, png.byteLength));
  const counts = new Map<number, number>();
  for (let y = 0; y < height; y++) {
    const line = rows[y]!;
    for (let x = 0; x < width; x++) {
      const o = x * bpp;
      if (bpp === 4 && line[o + 3]! < 255) continue;
      const k = (line[o]! << 16) | (line[o + 1]! << 8) | line[o + 2]!;
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
  }
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  return best === undefined ? undefined : `#${hex2(best[0] >> 16)}${hex2((best[0] >> 8) & 255)}${hex2(best[0] & 255)}`;
}

// ---- Design's bottom tool bar fits its panel ----

/** Where Design's bottom tool bar ends in a picture, and whether its controls end inside it. The bar is the Quiet style's: 46 CSS px
 *  tall, its bottom 62 above the panel's, centred on the canvas (the panel's width in MOSS), its controls in a 30 px row at its middle, 8 px
 *  of padding at each end. Read on one row 6 px below the pill's top (inside it, above its controls): from the panel's middle to the right
 *  while the pill's own fill lasts, which is the pill's right edge (its corner curve is about 5 px in on that row). Then, on the controls' row,
 *  how many columns just inside that edge are the pill's fill alone: a bar that fits ends with its padding clear; one whose controls run on
 *  past its edge (cut off there) has none. `panel` is the panel's box in the picture's pixels, `k` the picture's pixels per CSS px. */
export function toolBarFit(png: Uint8Array, panel: Box, k: number): { right: number; panelRight: number; clear: number; fill: string; fits: boolean; why: string } {
  const { width, height, bpp, rows } = readPng(Buffer.from(png.buffer, png.byteOffset, png.byteLength));
  const at = (x: number, y: number): [number, number, number] => { const o = x * bpp; const l = rows[y]!; return [l[o]!, l[o + 1]!, l[o + 2]!]; };
  const near = (a: [number, number, number], b: [number, number, number]) => a.every((c, i) => Math.abs(c - b[i]!) <= 6);
  const hex = (c: [number, number, number]) => `#${c.map(hex2).join("")}`;
  const bottom = Math.min(height, Math.round(panel.y + panel.h));
  const edge = Math.min(width, Math.round(panel.x + panel.w));
  const panelRight = Math.round(edge / k);
  const y = Math.round(bottom - 102 * k);
  const cx = Math.round(panel.x + panel.w / 2);
  if (y < 0 || cx < 0 || cx >= width) return { right: NaN, panelRight, clear: 0, fill: "", fits: false, why: "the bar's row is outside the picture" };
  const fill = at(cx, y);
  let end = cx;
  while (end < edge && near(at(end, y), fill)) end++;
  const right = Math.round((end + 5 * k) / k);
  if (end >= edge) return { right, panelRight, clear: 0, fill: hex(fill), fits: false, why: `the bar's fill ${hex(fill)} runs on to the panel's right edge (${panelRight})` };
  const top = Math.round(bottom - 100 * k), low = Math.round(bottom - 71 * k);
  let clear = 0;
  for (let x = end - 1; x > cx; x--) {
    let plain = true;
    for (let yy = top; yy <= low && plain; yy++) plain = near(at(x, yy), fill);
    if (!plain) break;
    clear++;
  }
  const clearCss = Math.round((clear / k) * 10) / 10;
  const fits = right <= panelRight && clearCss >= 3;
  const why = fits
    ? `the bar ends at ${right}, inside the panel's right edge ${panelRight}, its last ${clearCss} px clear`
    : right > panelRight
      ? `the bar ends at ${right}, past the panel's right edge ${panelRight}`
      : `the bar's controls run on to its right edge at ${right} (${clearCss} px clear inside it, under 3): a control is cut off there`;
  return { right, panelRight, clear: clearCss, fill: hex(fill), fits, why };
}
