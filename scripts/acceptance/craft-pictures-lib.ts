// The pure parts of the Craft editors' picture job (craft-pictures.ts, `.github/workflows/picture-craft.yml`): which editors there are
// and how each is reached, the file names, the window widths, the blank-picture check and the artifact's index. Nothing here starts an
// app, so a test can run it (craft-pictures-lib.test.ts).
import { readPng } from "./ui-steps";

/** The three plugins that bring the nine Craft-based editor panels. */
export type CraftPlugin = "office" | "creative" | "media";

/** How one editor's document is opened so the editor is not empty. */
export type OpenKind = "office" | "creative" | "library" | "video" | "motion";

export interface EditorSpec {
  /** The picture name's first part, and the `editors` input's word. */
  key: string;
  plugin: CraftPlugin;
  /** The panel's title in the panel bar (the Other panels menu names it the same). */
  title: string;
  /** The panel's key in its plugin's manifest (`<plugin>#<panelKey>`). */
  panelKey: string;
  /** The editor's own name: the value of the panel root's `data-<plugin>-panel` and the manifest's download name. */
  app: string;
  open: OpenKind;
}

/** The nine editors, in the order the pictures are taken. */
export const EDITORS: readonly EditorSpec[] = [
  { key: "documents", plugin: "office", title: "Documents", panelKey: "documents", app: "wordcraft", open: "office" },
  { key: "sheets", plugin: "office", title: "Sheets", panelKey: "sheets", app: "gridcraft", open: "office" },
  { key: "slides", plugin: "office", title: "Slides", panelKey: "slides", app: "deckcraft", open: "office" },
  { key: "vector", plugin: "creative", title: "Vector", panelKey: "vector", app: "vectorcraft", open: "creative" },
  { key: "pdf", plugin: "creative", title: "PDF", panelKey: "pdf", app: "pdfcraft", open: "creative" },
  { key: "design", plugin: "creative", title: "Design", panelKey: "design", app: "figcraft", open: "creative" },
  { key: "photos", plugin: "creative", title: "Photo library", panelKey: "photos", app: "lightcraft", open: "library" },
  { key: "video", plugin: "media", title: "Video", panelKey: "video", app: "filmcraft", open: "video" },
  { key: "motion", plugin: "media", title: "Motion", panelKey: "motion", app: "effectcraft", open: "motion" },
];

/** The `editors` input: a comma list of keys, empty or `all` for every editor. Throws on a word that is no editor. */
export function parseEditors(input: string | undefined): EditorSpec[] {
  const words = (input ?? "").split(",").map((w) => w.trim().toLowerCase()).filter((w) => w !== "");
  if (words.length === 0 || words.includes("all")) return [...EDITORS];
  const bad = words.filter((w) => !EDITORS.some((e) => e.key === w));
  if (bad.length > 0) throw new Error(`no editor named ${bad.join(", ")} (the editors are ${EDITORS.map((e) => e.key).join(", ")})`);
  return EDITORS.filter((e) => words.includes(e.key));
}

/** The selectors of an editor panel: its view in the window, and its root, state, button, name and progress in the plugin's frame. */
export function selectorsOf(e: EditorSpec): { view: string; root: string; stateAttr: string; primary: string; name: string; progress: string; dirty: string } {
  return {
    view: `[data-view="${e.plugin}#${e.panelKey}"]`,
    root: `[data-${e.plugin}-panel=${e.app}]`,
    stateAttr: `data-${e.plugin}-state`,
    primary: `button.${e.plugin}__primary`,
    name: `.${e.plugin}__name`,
    progress: `[data-${e.plugin}-progress]`,
    dirty: `[data-${e.plugin}-dirty]`,
  };
}

export type Scheme = "light" | "dark";
export const SCHEMES: readonly Scheme[] = ["light", "dark"];

/** The two panel widths. `drawer` is the drawer's default (shell styles.css `.cl-window[data-panel-mode="drawer"] .cl-window__panel`, 460 px);
 *  `column` is whatever the column layout gives at the window's width (`minmax(360px, 2fr) minmax(0, 3fr)`). */
export type Width = "drawer" | "column";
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

/** `<panel>-<width>-<light|dark>.png`: `documents-460-light.png`, `sheets-column-dark.png`, `files-column-light.png`. */
export function pictureName(panel: string, width: Width, scheme: Scheme): string {
  return `${panel}-${width === "drawer" ? String(DRAWER_WIDTH) : "column"}-${scheme}.png`;
}

/** Every picture a full run makes: 9 editors x 2 widths x 2 schemes, and the Files panel alone once per scheme. */
export function expectedPictures(editors: readonly EditorSpec[], withFiles = true): string[] {
  const names: string[] = [];
  for (const e of editors) for (const w of ["drawer", "column"] as const) for (const s of SCHEMES) names.push(pictureName(e.key, w, s));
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

/** A picture that is (near) one colour: the most common colour holds 97 % of it or more, or fewer than 3 colours each hold a thousandth.
 *  A whole MOSS window with an editor in it is never that. Says why in `reason`. */
export function blankPicture(png: Uint8Array): { blank: boolean; reason: string } {
  const s = colourSpread(png);
  const blank = s.top >= 0.97 || s.colours < 3;
  return { blank, reason: `${s.width}x${s.height}, the commonest colour holds ${(s.top * 100).toFixed(1)}%, ${s.colours} colours each hold 0.1% or more` };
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
export function indexMarkdown(o: { when: string; ref: string; windowSize: string; lines: readonly PictureLine[]; editors: readonly { key: string; title: string; version: string; source: string; note: string }[]; problems: readonly string[] }): string {
  const out: string[] = [];
  out.push("# Craft editor pictures", "");
  out.push(`Taken ${o.when} from ${o.ref}. The window is ${o.windowSize} (content size); each picture is the whole MOSS window, captured by the app's own capture, with the Files panel and the editor's panel open.`);
  out.push("Widths: `460` is the drawer's default panel width; `column` is the column layout's width at the window's full size. Appearance is the app's own Theme setting (light or dark).", "");
  out.push("## Editors", "", "| editor | panel | version | editor files from | note |", "|---|---|---|---|---|");
  for (const e of o.editors) out.push(`| ${e.key} | ${e.title} | ${e.version} | ${e.source} | ${e.note.replace(/\|/g, "/")} |`);
  out.push("", "## Pictures", "", "| file | panel | width | appearance | version | panel px | window | picture |", "|---|---|---|---|---|---|---|---|");
  for (const l of o.lines) out.push(`| ${l.file} | ${l.panel} | ${l.width} | ${l.scheme} | ${l.version} | ${l.panelWidth ?? ""} | ${l.window ?? ""} | ${l.size ?? ""} |`);
  out.push("", "## Problems", "");
  if (o.problems.length === 0) out.push("none");
  else for (const p of o.problems) out.push(`- ${p}`);
  out.push("");
  return out.join("\n");
}
