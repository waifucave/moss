// The Creative plugin (plugins/creative) in the real headless app, on a coding session's tab: its four panels' editors are
// MOSS's own bundled builds (staged by the workflow), opening with no press and no download; a .pdf opened from
// the Files panel's preview ("Open in PDF"); a bot in that coding session editing the open document with the creative tools
// and saving it through MOSS's files; Vector's save rules (an .ai, .eps or .pdf never written in place, an .svg Save as to the
// same file with its sheet, a Save as .svg that is a real .svg); opening B over an edited A (refused, then with discard,
// the editor's list holding B and not A); the PDF's file.preview (and none for .svg); closing and reopening each panel with the
// shell's own "has changes that aren't saved" question. The plugin is one of the repo's top-level plugins, so a source run
// has it bundled and running with no card; nothing is installed here.
//
// The bundled editors are staged into the source run on GitHub's runners only (the workflow stages them), so these rows
// run there: off a runner each row says so and skips. Every fact is printed as an evidence line, `creative <os> <fact>=<value>`. Rows say what they assert.
import { inkOf, STROKE, strayFrom } from "./stroke";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { deflateSync } from "node:zlib";
import { downloadNameFolder } from "../../packages/core/src/plugin-downloads/paths";
import { thisPlatform } from "../../packages/core/src/registry/core";
import { answerOf, callTurn, checkEditorTab, closeOwnPanel, fail, layerDocs, openOwnPanel, sleep, treeDocs, until, type ExampleCtx } from "./example-steps";
import { dumpFrames, ensureCodingSession, FILES_FOLDER, readPng, toCodingSession } from "./ui-steps";
import { cameBack, copied, stopPage } from "./kept-step";
import { renamesInLibrary, showsInLibrary } from "./library-step";
import { pressSaveKey, savedByKey } from "./save-key";

export const CREATIVE_PDF_STEP = "creative: the PDF panel's bundled editor starts with no press and no download; a .pdf opened from the Files preview's \"Open in PDF\"; the coding session's bot rotates a page (CreativeExecute), saves in place (CreativeSave) and the .pdf on disk is still a PDF and changed; CreativeScreenshot answers a picture";
export const CREATIVE_VECTOR_STEP = "creative: the Vector panel's bundled editor starts with no press and no download (its API appearing is its start); an .svg opened by the bot, a rectangle added (CreativeExecute), saved as an .svg at a path of its own (CreativeSave): the original is unchanged, the new file is an .svg holding the added shape, and the panel's unsaved dot is gone; CreativeScreenshot answers a picture";
export const CREATIVE_VECTOR_FIT_STEP = "creative: Vector shows a drawing's whole artboard when it opens beside the conversation, fits it again when the panel fills the window and when it goes back, and leaves a zoom chosen since then as it is";
export const CREATIVE_REFUSAL_STEP = "creative: an .ai, an .eps and a .pdf opened in Vector are never saved in place: the bot's CreativeSave to the file's own path is refused and the file on disk is byte-identical, while a Save as .svg beside it is written";
export const CREATIVE_SVG_STEP = "creative: an .svg opened in Vector: the panel's Save as… shows the sheet \"The artwork is kept; the file's markup is rewritten: shapes, transforms, layers and ids may change\", and on Continue writes over the same file; the bot's CreativeSave to the same path overwrites it too";
export const CREATIVE_DISCARD_STEP = "creative: in each panel, opening B over an edited A is refused (\"A has unsaved changes. Save it first, or pass discard: true\"), then opens with discard: true, and the editor's own list holds B and not A";
export const CREATIVE_PREVIEW_STEP = "creative: the Files panel's preview of a .pdf offers \"Open in PDF\" and that of an .svg and an .ai offer none of the plugin's (only the PDF has a preview); the .ai's way in, \"Open in Vector\", opens it in the Vector panel";
export const CREATIVE_CLOSE_STEP = "creative: a panel with an edited document asks the shell's \"Close X? It has changes that aren't saved\" when closed; after a save it doesn't (no stale question); each panel closed and opened again starts its editor again";
export const CREATIVE_KEY_STEP = "creative: the person's own save key (Cmd+S on macOS, Ctrl+S elsewhere, real key presses) in PDF and in Vector writes the change: closed, opened again, and the change is in the file; the same with Shift, which asks for a place and leaves the first file as it was; Vector asks for its place the first time and then no more, and never writes over the .svg it opened";
export const CREATIVE_STROKE_STEP = "creative: a stroke drawn by hand with a pause in it, the button held, goes where the hand went in PDF and in Vector: every point the saved file holds is on the way it was given, none anywhere else";
export const CREATIVE_READ_STEP = "creative: a scanned page with no text of its own in PDF: Recognize Text has the computer's own text recognition read it (macOS, Windows, or Tesseract on a Linux that has it), its words are selected with the mouse and highlighted, and a PDF reader that isn't the editor's (macOS's own, else Mozilla's) finds them, accents included, in the file that was saved; the file opens again (GitHub's Mac has no neural engine, so the preparation a person's Mac makes at the first page isn't in this row); on a Linux without Tesseract the command isn't offered";
export const CREATIVE_DESIGN_STEP = "creative: the Design panel's bundled editor started; a REST .json opened by the bot (a save in place refused, the file byte-identical) and saved as a .figcraft beside it, a shape added (CreativeExecute) and saved in place (CreativeSave): the file on disk changed, no unsaved dot, and it re-opens holding the shape";
export const CREATIVE_DESIGN_FIG_STEP = "creative: a .fig opened in Design is never saved in place: the bot's CreativeSave to its own path (and with none) is refused with \"a .fig is opened as a copy; save as .figcraft, or export a .fig under another name\" and the file is byte-identical, while a Save as .figcraft beside it is written";
export const CREATIVE_DESIGN_OPEN_STEP = "creative: the Files panel offers \"Open in Design\" for a .fig (a way in, never a preview of the plugin's), and pressing it opens the .fig in the Design panel as a copy";
export const CREATIVE_DESIGN_KEY_STEP = "creative: the person's own Cmd+S (macOS, a real Meta key press) or Ctrl+S (Linux) in the Design editor saves the open .figcraft through the managed save: the file on disk changes and the panel shows no unsaved dot";
export const CREATIVE_DESIGN_DISCARD_STEP = "creative: in Design, opening B over an edited A is refused (\"A has unsaved changes. Save it first, or pass discard: true\"), then opens with discard: true";
export const CREATIVE_LARGE_PDF_STEP = "creative: a .pdf of more than 8 MB opens in PDF, is changed by the bot and saved in place: whole on disk, still a PDF, and it opens again; a save over it after another program changed it is refused, and written with replace: true";
export const CREATIVE_LARGE_VECTOR_STEP = "creative: an .svg of more than 8 MB opens in Vector and is saved as an .svg beside it with a shape added: whole on disk, the first file unchanged, and it opens again";
export const CREATIVE_LARGE_DESIGN_STEP = "creative: a design with a large picture in it is saved as a .figcraft of more than 8 MB, opens again, a shape is added and saved in place: whole on disk, and it opens again with the shape";
export const CREATIVE_PHOTO_ASK_STEP = "creative: with no Photo panel open, a bot's PhotoStatus, PhotoCommands and PhotoInspect never ask for PhotoCraft's command-line program (each says it isn't downloaded yet, with no card); its first PhotoOpen raises the plugin's own confirm card, answered no, the bot is told plainly and nothing is downloaded";
export const CREATIVE_PHOTO_INVERT_STEP = "creative: the confirm card answered yes, the engine places PhotoCraft's command-line program (its path printed) and a bot's PhotoExecute image.adjustments.invert and PhotoSave leave the PNG that was opened as it is and write a .psd beside it, whose copy as a PNG has every pixel really inverted; no PhotoCraft application is running and no panel opened";
export const CREATIVE_PHOTO_CONVERT_STEP = "creative: a bot's PhotoSave with a path makes a copy by the program's convert: a PNG saved as a .jpg starts FF D8 FF, and the PNG on disk is unchanged";
export const CREATIVE_PHOTO_LOWER_STEP = "creative: PhotoExecute with `layer` works on that layer, by the real command-line program: of two new layers the stroke is on the lower one in the .psd and not on the top one; a layer that isn't there is refused with the names of those that are";
export const CREATIVE_PHOTO_LAYERS_STEP = "creative: two PhotoExecute calls on a .png build on one another, by the real command-line program: the first makes a layer, the second paints on it; the .psd PhotoSave writes holds both layers, the stroke on the new one; an export as .png is one flat picture with the stroke in it, and the picture that was opened is unchanged";
export const CREATIVE_PHOTO_OWN_STEP = "creative: two coding sessions with a picture each: each one's PhotoExecute and PhotoSave land in its own .psd, by the real command-line program; a save over the other's file, and over a .psd the other saved since, is refused; with one session's picture open and changed in the Photo panel, the other's CreativeOpen makes a copy of its own, is refused with show: true while that work isn't saved, and shows its picture there after";
export const CREATIVE_LIBRARY_ADD_STEP = "creative: the Photo library panel's bundled editor starts with no press and no download, empty, and the once-only sentence about where the photos live is shown; a JPEG and a PNG added by the bot (LibraryAdd), an exposure edit (LibraryExecute): the originals on disk are byte-identical";
export const CREATIVE_LIBRARY_CLOSE_STEP = "creative: the library survives a close: the Photo library panel closed and opened again still holds both photos (found by name) and the edit, and shows the sentence no more";
export const CREATIVE_LIBRARY_EXPORT_STEP = "creative: each export the Photo library offers (.jpg, .png, .tif, .webp) is written to a new path and sniffed by its magic bytes; an export over the source photo's own path is refused with a plain sentence and the photo is byte-identical; an .avif is refused";
export const CREATIVE_LIBRARY_OPEN_STEP = "creative: the Files panel offers \"Open in Photo library\" for an image while the stock image preview is still shown (no preview of the plugin's for an image); pressing it adds the photo to the library";
export const CREATIVE_LIBRARY_BACKUP_STEP = "creative: a bot's LibraryBackup writes the library to a new .zip through MOSS's files (its magic bytes), the library's own backup is kept in the plugin's data folder and LibraryStatus says so; the sentence about where the photos live was shown once and is not shown again after a reopen";
export const CREATIVE_LIBRARY_WAITING_STEP = "creative: exported photos that wait for a place are unsaved work: Quit asks first, and after Keep open the panel still has them and its Save them… writes them into the folder picked; when MOSS is ended with no question, the library says which photo wasn't saved when it opens again, until OK is pressed";
export const CREATIVE_LIBRARY_RESTART_STEP = "creative: the library survives an app restart: the backup is kept in the plugin's data folder, the app is quit and started again, the backup file is still there, and the Photo library panel opened holds the photos added by name and the edit again";
export const CREATIVE_LIBRARY_BROKEN_STEP = "creative: a kept backup that is not a zip: after an app restart the Photo library panel says plainly that the library could not be brought back, LibraryStatus says the restore failed, and the backup file's bytes are unchanged";
export const CREATIVE_VIEW_STEP = "creative: the library shows a .pdf and an .eps a session made beside its list, each in its editor and unchanged on disk";
export const CREATIVE_LIBRARY_NAME_STEP = "creative: a .pdf of the person's own, open beside the library's list with a change that isn't saved, gets another name in its editor: the page, the list, the disk and a later opening go by it, the change stays and is saved there; a name that is taken is said and changes nothing";
export const CREATIVE_KEPT_STEP = "creative: MOSS ended with no question while a drawing in Vector isn't saved, and Design's page stopped with a design that isn't: each has the work back by itself when it opens again and says so, the file is as it was, and a save writes the change";
export const CREATIVE_STEPS = [CREATIVE_PDF_STEP, CREATIVE_VECTOR_STEP, CREATIVE_VECTOR_FIT_STEP, CREATIVE_REFUSAL_STEP, CREATIVE_SVG_STEP, CREATIVE_DISCARD_STEP, CREATIVE_PREVIEW_STEP, CREATIVE_CLOSE_STEP, CREATIVE_KEY_STEP, CREATIVE_STROKE_STEP, CREATIVE_VIEW_STEP, CREATIVE_LIBRARY_NAME_STEP, CREATIVE_READ_STEP, CREATIVE_DESIGN_STEP, CREATIVE_DESIGN_FIG_STEP, CREATIVE_DESIGN_OPEN_STEP, CREATIVE_DESIGN_KEY_STEP, CREATIVE_DESIGN_DISCARD_STEP, CREATIVE_LARGE_PDF_STEP, CREATIVE_LARGE_VECTOR_STEP, CREATIVE_LARGE_DESIGN_STEP, CREATIVE_PHOTO_ASK_STEP, CREATIVE_PHOTO_INVERT_STEP, CREATIVE_PHOTO_CONVERT_STEP, CREATIVE_PHOTO_LAYERS_STEP, CREATIVE_PHOTO_LOWER_STEP, CREATIVE_PHOTO_OWN_STEP, CREATIVE_LIBRARY_ADD_STEP, CREATIVE_LIBRARY_CLOSE_STEP, CREATIVE_LIBRARY_EXPORT_STEP, CREATIVE_LIBRARY_OPEN_STEP, CREATIVE_LIBRARY_BACKUP_STEP, CREATIVE_LIBRARY_WAITING_STEP, CREATIVE_LIBRARY_RESTART_STEP, CREATIVE_LIBRARY_BROKEN_STEP, CREATIVE_KEPT_STEP] as const;

/** What a save of a REST .json opened in Design says (the plugin's `JSON_READ_ONLY`). */
export const JSON_SENTENCE = "a .json is opened read-only; save as .figcraft";
/** What a save of a .fig opened in Design says (word for word; the plugin's `FIG_COPY`). */
export const FIG_SENTENCE = "a .fig is opened as a copy; save as .figcraft, or export a .fig under another name";

export const PLUGIN_ID = "creative";
export const SKIPPED_NO_APP = "creative: this run does not own its app (no restartApp: only a unit's own window can quit and start it again), so the restart rows prove nothing here";
export const SKIPPED_OFF_GITHUB = "creative: runs on GitHub's runners only (the bundled editors are staged there)";
/** The file the unit's app reads its file pickers' answers from, in the run's folder (run.ts sets MOSS_TEST_PICK_FILES). */
export const UNIT_FILE_PICKS = "unit-files.pick";
/** The file the unit's app reads one Quit's answer from (`cancel` or `quit`), in the run's folder (run.ts sets MOSS_TEST_QUIT_FILE). */
const UNIT_QUIT_FILE = "unit-quit-answer";

export function onRunner(env: Record<string, string | undefined> = process.env): boolean {
  return env.GITHUB_ACTIONS === "true";
}

export function osName(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? "windows" : platform === "darwin" ? "macos" : "linux";
}

// ---- the files the rows work on ----

const PLAN = "Plan.pdf";
const PLAN2 = "Plan2.pdf";
const LOGO = "Logo.svg";
const LOGO2 = "Logo2.svg";
const ART_AI = "Art.ai";
const ART_EPS = "Art.eps";
const ART_PDF = "Art.pdf";
const DESIGN_JSON = "Design.json";
const DESIGN_FIGCRAFT = "Design.figcraft";
const DESIGN_FIG = "Design-copy.fig";
const DESIGN_COPY_FIGCRAFT = "Design-copy.figcraft";

/** A small REST-API file JSON (what `GET /v1/files/:key` answers): a page with no colour set (the default page colour), a frame, a rectangle and a text. Design opens it read-only. */
export function designRestJson(name = "Design"): Uint8Array {
  const doc = {
    name, schemaVersion: 0, components: {}, styles: {},
    document: {
      id: "0:0", name: "Document", type: "DOCUMENT",
      children: [{
        id: "0:1", name: "Page 1", type: "CANVAS",
        children: [{
          id: "1:1", name: "Frame A", type: "FRAME", absoluteBoundingBox: { x: 0, y: 0, width: 400, height: 300 },
          fills: [{ type: "SOLID", color: { r: 0.95, g: 0.95, b: 0.95, a: 1 } }], clipsContent: true,
          children: [
            { id: "1:2", name: "Red box", type: "RECTANGLE", absoluteBoundingBox: { x: 20, y: 20, width: 120, height: 80 }, fills: [{ type: "SOLID", color: { r: 1, g: 0.42, b: 0.42, a: 1 } }], cornerRadius: 8 },
            { id: "1:3", name: "Greeting", type: "TEXT", characters: "Hello", absoluteBoundingBox: { x: 30, y: 140, width: 160, height: 30 }, style: { fontFamily: "Inter", fontSize: 24 } },
          ],
        }],
      }],
    },
  };
  return new TextEncoder().encode(JSON.stringify(doc));
}

/** A one-page PDF with a line of text, its xref offsets true. */
export function onePagePdf(text = "CREATIVE PLAN"): Uint8Array {
  const content = `BT /F1 18 Tf 20 90 Td (${text}) Tj ET`;
  const objs = [
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 220 160]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>",
    `<</Length ${content.length}>>\nstream\n${content}\nendstream`,
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out);
}

/** A small SVG: a rectangle, a circle and a line of text. */
export function smallSvg(mark = "Logo"): Uint8Array {
  return new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160" viewBox="0 0 240 160"><rect id="r1" x="10" y="10" width="100" height="70" fill="#cc3344"/><circle id="c1" cx="170" cy="60" r="40" fill="#2255cc"/><text id="t1" x="20" y="130" font-size="18" font-family="sans-serif" fill="#111111">${mark}</text></svg>`);
}

/** A minimal EPS: a bounding box and a filled rectangle. */
export function smallEps(): Uint8Array {
  return new TextEncoder().encode("%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 120 80\n%%EndComments\n1 0 0 setrgbcolor\n10 10 100 60 rectfill\nshowpage\n%%EOF\n");
}

/** The count of drawn shapes in an .svg's text. */
export const shapeCount = (svg: string): number => (svg.match(/<(rect|path|polygon|circle|ellipse)\b/g) ?? []).length;

/** From here a panel reads and writes a file itself, past its channel (the plugin's `LARGE`). */
export const LARGE_FILE = 8 * 1024 * 1024;

/** Bytes that don't get smaller when packed, the same ones each time. */
function noise(length: number): Buffer {
  const out = Buffer.alloc(length);
  let x = 0x2545f491;
  for (let i = 0; i < length; i++) { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; out[i] = x & 255; }
  return out;
}

/** A page with a picture of about 10 MB on it. */
export function largePdf(): Uint8Array {
  const w = 2000, h = 1700, picture = noise(w * h * 3), content = "q 200 0 0 140 10 10 cm /P Do Q";
  const objs = [
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 220 160]/Contents 4 0 R/Resources<</XObject<</P 5 0 R>>>>>>",
    `<</Length ${content.length}>>\nstream\n${content}\nendstream`,
  ].map((o) => Buffer.from(o, "latin1"));
  objs.push(Buffer.concat([
    Buffer.from(`<</Type/XObject/Subtype/Image/Width ${w}/Height ${h}/ColorSpace/DeviceRGB/BitsPerComponent 8/Length ${picture.length}>>\nstream\n`, "latin1"),
    picture, Buffer.from("\nendstream", "latin1"),
  ]));
  const parts: Buffer[] = [Buffer.from("%PDF-1.4\n", "latin1")];
  let at = parts[0]!.length;
  const offsets = objs.map((o, i) => {
    const here = at, part = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, "latin1"), o, Buffer.from("\nendobj\n", "latin1")]);
    parts.push(part);
    at += part.length;
    return here;
  });
  parts.push(Buffer.from(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${at}\n%%EOF\n`, "latin1"));
  return new Uint8Array(Buffer.concat(parts));
}

/** A rectangle and a picture of about 9 MB in the file itself. */
export function largeSvg(): Uint8Array {
  const w = 1800, h = 1700, n = noise(w * h * 3);
  const png = Buffer.from(paintedPng(w, h, (x, y) => { const i = (y * w + x) * 3; return [n[i]!, n[i + 1]!, n[i + 2]!]; })).toString("base64");
  return new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" width="240" height="160" viewBox="0 0 240 160"><rect id="r1" x="10" y="10" width="60" height="40" fill="#cc3344"/><image x="80" y="10" width="150" height="140" href="data:image/png;base64,${png}"/></svg>\n`);
}

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex").slice(0, 16);
const bytesOf = (file: string): Uint8Array => new Uint8Array(readFileSync(file));
const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && sha(a) === sha(b);

interface Run { folder?: string; session?: string; failed?: string }
const run: Run = {};

const out = (line: string): void => console.error(`creative ${osName()} ${line.replace(/\s+/g, " ").slice(0, 600)}`);

// ---- driving the app (the same moves as the office rows') ----

async function inLayer<T>(ctx: ExampleCtx, expr: string): Promise<{ session: string; value: T } | undefined> {
  for (const d of await layerDocs(ctx.cdp, PLUGIN_ID)) {
    const v = await ctx.cdp.evaluate(d.session, expr).catch(() => undefined);
    if (v !== undefined && v !== null && v !== false && v !== "") return { session: d.session, value: v as T };
  }
  return undefined;
}

async function pressInLayer(ctx: ExampleCtx, what: string, selector: string, text?: string, ms = 30_000): Promise<void> {
  const at = await until(what, ms, async () => {
    for (const d of await layerDocs(ctx.cdp, PLUGIN_ID)) {
      const c = await ctx.cdp.centerOf(d.session, selector, text).catch(() => undefined);
      if (c !== undefined) return { session: d.session, c };
    }
    return undefined;
  }, () => dumpFrames(ctx.cdp));
  await ctx.cdp.click(at.session, at.c.x, at.c.y);
  await sleep(700);
}

async function pressInTree(ctx: ExampleCtx, what: string, selector: string, text?: string, ms = 30_000): Promise<void> {
  const at = await until(what, ms, async () => {
    for (const d of await treeDocs(ctx.cdp)) {
      const c = await ctx.cdp.centerOf(d.session, selector, text).catch(() => undefined);
      if (c !== undefined) return { session: d.session, c };
    }
    return undefined;
  }, () => dumpFrames(ctx.cdp));
  await ctx.cdp.click(at.session, at.c.x, at.c.y);
  await sleep(700);
}

const inTreeHas = async (ctx: ExampleCtx, sel: string): Promise<boolean> => {
  for (const d of await treeDocs(ctx.cdp)) if ((await ctx.cdp.evaluate(d.session, `!!document.querySelector(${JSON.stringify(sel)})`).catch(() => false)) === true) return true;
  return false;
};

const inLayerHas = async (ctx: ExampleCtx, sel: string): Promise<boolean> => (await inLayer<boolean>(ctx, `!!document.querySelector(${JSON.stringify(sel)})`)) !== undefined;

interface PanelSel { title: string; key: "vector" | "pdf" | "design" | "photo" | "photos"; app: string; button: string; view: string; root: string }
const panelOf = (title: string, key: "vector" | "pdf" | "design" | "photo" | "photos", app: string): PanelSel => ({ title, key, app, button: `[data-own-panel="${PLUGIN_ID}#${key}"]`, view: `[data-view="${PLUGIN_ID}#${key}"], [data-view^="${PLUGIN_ID}#${key}:"]`, root: `[data-creative-panel=${app}]` });
const VECTOR = panelOf("Vector", "vector", "vectorcraft");
const PDF = panelOf("PDF", "pdf", "pdfcraft");
const DESIGN = panelOf("Design", "design", "figcraft");
const PHOTO = panelOf("Photo", "photo", "photocraft");
const PHOTOS = panelOf("Photo library", "photos", "lightcraft");
const stateOf = (ctx: ExampleCtx, p: PanelSel) => inLayer<string>(ctx, `(document.querySelector(${JSON.stringify(p.root)}) || {}).getAttribute?.('data-creative-state') || ''`);
const isOpen = (ctx: ExampleCtx, p: PanelSel) => inTreeHas(ctx, p.view);
const nameIn = async (ctx: ExampleCtx, p: PanelSel): Promise<string> => (await inLayer<string>(ctx, `(document.querySelector('${p.root} .creative__name') || {}).textContent || ''`))?.value ?? "";
const dirtyDot = async (ctx: ExampleCtx, p: PanelSel): Promise<boolean> => inLayerHas(ctx, `${p.root} [data-creative-dirty]`);

async function togglePanel(ctx: ExampleCtx, p: PanelSel, ms: number): Promise<string> {
  // One way to open or close an added panel (the bar's button, a plugin's own menu, or Other panels), by its title.
  const action = (await isOpen(ctx, p))
    ? closeOwnPanel(ctx.cdp, p.title, ms, `${PLUGIN_ID}#${p.key}`)
    : openOwnPanel(ctx.cdp, p.title, ms);
  return action;
}

async function openPanel(ctx: ExampleCtx, p: PanelSel): Promise<string> {
  let why = "";
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      if (!(await isOpen(ctx, p))) out(`${p.key} toggled_from=${await togglePanel(ctx, p, attempt === 0 ? 45_000 : 15_000)}`);
      return await until(`the ${p.title} panel's frame`, 20_000, async () => (await stateOf(ctx, p))?.value);
    } catch (e) {
      why = String((e as Error).message ?? e).slice(0, 200);
    }
  }
  return fail(`the ${p.title} panel didn't open (${why})`);
}

/** Closes a panel with nothing unsaved (a panel holding unsaved work asks first: closeAsked says what it answered). */
async function closePanel(ctx: ExampleCtx, p: PanelSel): Promise<void> {
  for (let attempt = 0; attempt < 3 && (await isOpen(ctx, p)); attempt++) {
    await togglePanel(ctx, p, 10_000).catch(() => undefined);
    await sleep(500);
    if (await inTreeHas(ctx, "[data-close-confirm]")) await pressInTree(ctx, "Close anyway", "[data-close-confirm] button", "Close anyway", 5_000).catch(() => undefined);
  }
}

/** A panel's state once its download status has answered: a new panel says `download-checking` until then (it draws the same
 *  "Starting…" line as a start, never the button), so a read in that moment is "not yet known", not "absent". Bounded. */
async function settledState(ctx: ExampleCtx, p: PanelSel, first: string): Promise<string> {
  if (first !== "download-checking") return first;
  return until(`the ${p.title} panel's download check`, 30_000, async () => {
    const s = (await stateOf(ctx, p))?.value;
    return s !== undefined && s !== "download-checking" ? s : undefined;
  });
}

/** The editor of a panel fetched (on "Get the editor", if it isn't there) and started: how long it took. */
async function editorUp(ctx: ExampleCtx, p: PanelSel): Promise<number> {
  // Two panels show at most (with the Files panel): the other editors' panels go.
  for (const other of [VECTOR, PDF, DESIGN, PHOTO, PHOTOS]) if (other !== p && (await isOpen(ctx, other))) await closePanel(ctx, other);
  const opened = await openPanel(ctx, p);
  out(`${p.key} panel_state_at_open=${opened}`);
  const first = await settledState(ctx, p, opened);
  if (first !== opened) out(`${p.key} panel_state_after_check=${first}`);
  if (first.startsWith("download-")) fail(`${p.title} expected the bundled editor, got ${first}`);
  if (first === "download-absent" || first === "download-failed") {
    await pressInLayer(ctx, "Get the editor", `${p.root} button.creative__primary`);
    out(`${p.key} pressed=Get the editor`);
  }
  const t0 = Date.now();
  let progress = "";
  let sawStarting = false;
  await until(`the ${p.title} editor ready`, 8 * 60_000, async () => {
    const s = (await stateOf(ctx, p))?.value;
    const g = (await inLayer<string>(ctx, `(document.querySelector('${p.root} [data-creative-progress]') || {}).textContent || ''`))?.value;
    if (g !== undefined && g !== progress) { progress = g; out(`${p.key} progress=${g}`); }
    if (!sawStarting && (await inLayerHas(ctx, `${p.root} [data-creative-starting]`))) { sawStarting = true; out(`${p.key} starting_state_shown_after_ms=${Date.now() - t0}`); }
    if (s === "download-failed" || s === "failed") {
      const why = (await inLayer<string>(ctx, `[...document.querySelectorAll('${p.root} [role=alert]')].map((e) => e.textContent).join(' | ')`))?.value;
      out(`${p.key} panel_says=${s}: ${why ?? "no reason shown"}`);
      fail(`the ${p.title} panel says ${s}: ${why ?? "no reason shown"}`);
    }
    return s === "ready" ? s : undefined;
  }, async () => `state ${(await stateOf(ctx, p))?.value ?? "no frame"}; ${await dumpFrames(ctx.cdp)}`);
  const ms = Date.now() - t0;
  out(`${p.key} ready_after_ms=${ms}`);
  return ms;
}

/** The coding session's tab, with the rows' files in its folder. */
async function codingTab(ctx: ExampleCtx): Promise<string> {
  const codeId = (await ensureCodingSession(ctx, { withFile: true })) ?? fail("this run could not start a coding session");
  const folder = join(dirname(ctx.home), FILES_FOLDER);
  mkdirSync(folder, { recursive: true });
  const put = (name: string, bytes: Uint8Array) => { if (!existsSync(join(folder, name))) writeFileSync(join(folder, name), bytes); };
  put(PLAN, onePagePdf("CREATIVE PLAN"));
  put(PLAN2, onePagePdf("CREATIVE PLAN TWO"));
  put(LOGO, smallSvg("Logo"));
  put(LOGO2, smallSvg("Logo two"));
  put(ART_AI, onePagePdf("ART AI"));
  put(ART_EPS, smallEps());
  put(ART_PDF, onePagePdf("ART PDF"));
  put(DESIGN_JSON, designRestJson("Design"));
  run.folder = folder;
  run.session = codeId;
  await toCodingSession(ctx.cdp, codeId, (what, selector, text, ms) => pressInTree(ctx, what, selector, text, ms));
  return codeId;
}

async function treePath(ctx: ExampleCtx, name: string): Promise<string> {
  const computer = (await ctx.rpc.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]?.name ?? fail("computer.list lists no computer");
  return `home/${computer}/${FILES_FOLDER}/${name}`;
}

/** A bot's tool call in the coding session; its evidence line. An error answer is returned (not thrown) when `allowError`. */
async function tool(ctx: ExampleCtx, name: string, input: Record<string, unknown>, allowError = false): Promise<{ text: string; images: number; isError: boolean }> {
  const session = run.session ?? fail("no coding session");
  const seen = ctx.requests().length;
  const r = await callTurn(ctx, session, name, input);
  const images = ctx.requests().slice(seen).map((q) => q.toolResult?.images ?? 0).reduce((a, b) => Math.max(a, b), 0);
  out(`${name} ${JSON.stringify(input).slice(0, 120)} isError=${r.result.isError} images=${images} cards=${r.cards.length} text=${r.result.text.slice(0, 300)}`);
  if (r.result.isError && !allowError) fail(`${name}: ${r.result.text.slice(0, 240)}`);
  return { text: r.result.text, images, isError: r.result.isError === true };
}

/** The picture a tool answered: inline, or a PNG file the coding session's bridge saved and named. */
export function pictureOf(ctx: Pick<ExampleCtx, "home">, r: { text: string; images: number }): string {
  if (r.images > 0) return `inline images=${r.images}`;
  const m = /Saved an image to home\/[^/\s]+\/(\S+\.png)/.exec(r.text);
  if (m === null) return "none: no image and no saved file named";
  const file = join(dirname(ctx.home), ...m[1]!.split("/"));
  if (!existsSync(file)) return `none: ${m[1]} isn't in the home`;
  const b = readFileSync(file);
  const png = b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
  const w = png ? Buffer.from(b).readUInt32BE(16) : 0;
  const h = png ? Buffer.from(b).readUInt32BE(20) : 0;
  return png && w > 0 && h > 0 ? `file ${m[1]} png ${w}x${h} bytes=${b.length}` : `none: ${m[1]} isn't a PNG`;
}

const need = (): string => run.folder ?? fail(`needs the first row (${run.failed ?? "not run"})`);
const guard = <T>(row: string, f: () => Promise<T>) => async (): Promise<T> => {
  try {
    return await f();
  } catch (e) {
    run.failed = row;
    throw e;
  }
};

/** Waits until the panel's header names `name` (the panel's name moves only when the editor confirmed the open). */
const named = async (ctx: ExampleCtx, p: PanelSel, name: string) => {
  await until(`${name} in the ${p.title} panel`, 90_000, async () => ((await nameIn(ctx, p)) === name ? true : undefined));
  await checkEditorTab(ctx, PLUGIN_ID, p.key, name);
};

/** The Files panel with the file selected in its tree (a real press). */
async function selectInFiles(ctx: ExampleCtx, name: string): Promise<void> {
  await until("the Files toggle", 30_000, async () => {
    // Switch through the shared tab row. Hiding an editor to reach the
    // old shortcut would ask about its unsaved document.
    if (await inTreeHas(ctx, ".cl-panel__view[data-view=files]:not([hidden])")) return true;
    await openOwnPanel(ctx.cdp, "Files", 5_000);
    return undefined;
  }, async () => `the bar's toggles: ${(await Promise.all((await treeDocs(ctx.cdp)).map((d) => ctx.cdp.evaluate(d.session, "[...document.querySelectorAll('.cl-panel-toggle, [role=menuitemcheckbox]')].map((b) => (b.getAttribute('aria-label') || (b.innerText || '').trim()) + '=' + (b.getAttribute('aria-pressed') ?? b.getAttribute('aria-checked')) + (b.closest('[role=menu]') ? '(in a menu)' : '')).join(',')").catch(() => "")))).filter(Boolean).join(" | ") || "none"}`);
  await pressInTree(ctx, `${name} in the Files tree`, "[role=treeitem]", name, 20_000);
}

/** A real edit of the open PDF by the bot (view.rotate.cw is only the view: it saves identical bytes and never marks the document unsaved).
 *  Each candidate is tried until the panel shows the unsaved dot; every try is printed. */
const PDF_EDITS: readonly { command: string; params?: Record<string, unknown> }[] = [
  { command: "page.rotate_ccw" }, { command: "page.rotate", params: { degrees: 90 } }, { command: "page.insert_blank" }, { command: "page.duplicate" },
];
async function editPdf(ctx: ExampleCtx): Promise<string> {
  for (const e of PDF_EDITS) {
    const r = await tool(ctx, "CreativeExecute", { app: "pdf", command: e.command, ...(e.params !== undefined ? { params: e.params } : {}) }, true);
    const dot = await until(`the unsaved dot after ${e.command}`, 8_000, async () => ((await dirtyDot(ctx, PDF)) ? true : undefined)).then(() => true, () => false);
    out(`pdf_edit ${e.command} isError=${r.isError} dirty=${dot}`);
    if (dot) return e.command;
  }
  // What the editor says of itself, for the next round.
  for (const m of ["ui.state", "document.inspect"]) {
    const r = await tool(ctx, "CreativeRequest", { app: "pdf", method: m }, true);
    out(`pdf_fact ${m}=${r.text.replace(/\s+/g, " ").slice(0, 500)}`);
  }
  return fail("no page command marked the PDF as changed (each try is printed above)");
}

// ---- the rows ----

/** Row 1: PDF: get the editor, open from the Files preview, rotate and save in place by the bot, a picture. */
export async function creativePdfStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("pdf", async () => {
    const state = (await ctx.rpc.request<{ plugin: { state: string } }>("plugin.get", { id: PLUGIN_ID }).catch(() => undefined))?.plugin.state;
    out(`plugin_state=${state}`);
    if (state !== "running") fail(`the bundled creative plugin is ${state ?? "not installed"}, not running`);
    const code = await codingTab(ctx);
    out(`coding_session=${code}`);
    const ms = await editorUp(ctx, PDF);
    const file = join(need(), PLAN);
    const before = bytesOf(file);
    out(`plan_before sha=${sha(before)} bytes=${before.length}`);
    await closePanel(ctx, PDF);
    // The Files preview's press opens the panel itself and the file in it.
    await selectInFiles(ctx, PLAN);
    await pressInLayer(ctx, "the preview's Open in PDF", "[data-creative-preview=pdfcraft] button", "Open in PDF", 20_000);
    const said = await until("the preview's answer", 90_000, async () => {
      const t = (await inLayer<string>(ctx, "(document.querySelector('[data-creative-preview] [role=status]') || {}).textContent || ''"))?.value;
      return t !== undefined && !t.startsWith("Opening") ? t : undefined;
    }).catch(() => "no answer");
    out(`preview_said=${said}`);
    if (!(await isOpen(ctx, PDF))) fail(`the preview's press didn't open the PDF panel (it said: ${said})`);
    await named(ctx, PDF, PLAN);
    out(`opened_from_preview=${PLAN}`);
    const status = await tool(ctx, "CreativeStatus", {});
    if (!status.text.includes(PLAN)) fail(`CreativeStatus doesn't name ${PLAN} as open`);
    const edit = await editPdf(ctx);
    const saved = await tool(ctx, "CreativeSave", { app: "pdf" });
    if (!saved.text.startsWith("Saved")) fail(`CreativeSave: ${saved.text.slice(0, 200)}`);
    const after = bytesOf(file);
    const head = new TextDecoder().decode(after.subarray(0, 5));
    out(`plan_after sha=${sha(after)} bytes=${after.length} starts=${JSON.stringify(head)} has_rotate=${new TextDecoder("latin1").decode(after).includes("/Rotate")}`);
    if (head !== "%PDF-") fail(`the saved file isn't a PDF (it starts ${JSON.stringify(head)})`);
    if (same(before, after)) fail("the .pdf on disk didn't change");
    const dot = await dirtyDot(ctx, PDF);
    out(`dirty_after_save=${dot}`);
    if (dot) fail("the panel still shows unsaved changes after the save");
    const shot = await tool(ctx, "CreativeScreenshot", { app: "pdf" });
    const picture = pictureOf(ctx, shot);
    out(`screenshot ${picture}`);
    if (picture.startsWith("none")) fail(`CreativeScreenshot answered no picture (${shot.text.slice(0, 160)})`);
    return `creative ${osName()}: the PDF panel's bundled editor started with no press and no download (ready in ${ms} ms); ${PLAN} opened from the Files preview; the bot's CreativeExecute ${edit} and CreativeSave said "${saved.text.slice(0, 60)}"; on disk a PDF that changed; no unsaved dot after; a picture (${picture})`;
  })();
}

/** Row 2: Vector: get the editor, open an .svg, add a rectangle, save as an .svg beside it, a picture. */
export async function creativeVectorStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("vector", async () => {
    const folder = need();
    const ms = await editorUp(ctx, VECTOR);
    const original = bytesOf(join(folder, LOGO));
    const logo = await treePath(ctx, LOGO);
    const opened = await tool(ctx, "CreativeOpen", { path: logo, app: "vector" });
    if (!opened.text.startsWith("Opened")) fail(`CreativeOpen: ${opened.text.slice(0, 200)}`);
    await named(ctx, VECTOR, LOGO);
    const inspected = await tool(ctx, "CreativeInspect", { app: "vector" });
    out(`inspect_title_named=${inspected.text.includes(LOGO)}`);
    // The control methods CreativeRequest names for Vector.
    for (const [method, params] of [["engine.commands", {}], ["ui.inspect", {}], ["ui.menu.list", {}], ["ui.tool.list", {}], ["ui.tool.select", { tool: "selection" }]] as const) {
      const r = await tool(ctx, "CreativeRequest", { app: "vector", method, params }, true);
      if (r.isError || !r.text.startsWith(`In ${LOGO} (the Vector panel):`)) fail(`CreativeRequest ${method}: ${r.text.slice(0, 200)}`);
    }
    await tool(ctx, "CreativeExecute", { app: "vector", command: "shape.rectangle", params: { x: 20, y: 20, width: 60, height: 40 } });
    await until("the unsaved dot after the edit", 30_000, async () => ((await dirtyDot(ctx, VECTOR)) ? true : undefined));
    out("dirty_after_edit=true");
    const outPath = await treePath(ctx, "Logo-out.svg");
    const noPath = await tool(ctx, "CreativeSave", { app: "vector" }, true);
    if (!noPath.isError) fail("CreativeSave with no path wasn't refused in Vector (it never saves in place)");
    const saved = await tool(ctx, "CreativeSave", { app: "vector", path: outPath });
    if (!saved.text.startsWith("Saved")) fail(`CreativeSave: ${saved.text.slice(0, 200)}`);
    const file = join(folder, "Logo-out.svg");
    if (!existsSync(file)) fail("Logo-out.svg isn't on disk");
    const text = new TextDecoder().decode(bytesOf(file));
    const was = shapeCount(new TextDecoder().decode(original));
    const now = shapeCount(text);
    out(`logo_out bytes=${text.length} is_svg=${/<svg[\s>]/.test(text)} shapes_before=${was} shapes_after=${now}`);
    if (!/<svg[\s>]/.test(text)) fail("the saved file isn't an .svg");
    if (now <= was) fail(`the saved .svg holds no more shapes (${was} → ${now}) than the original: the added rectangle is missing`);
    if (!same(original, bytesOf(join(folder, LOGO)))) fail(`${LOGO} on disk changed: Vector must never save in place`);
    const dot = await dirtyDot(ctx, VECTOR);
    out(`dirty_after_save=${dot}`);
    if (dot) fail("the panel still shows unsaved changes after the save");
    const shot = await tool(ctx, "CreativeScreenshot", { app: "vector" });
    const picture = pictureOf(ctx, shot);
    out(`screenshot ${picture}`);
    if (picture.startsWith("none")) fail(`CreativeScreenshot answered no picture (${shot.text.slice(0, 160)})`);
    return `creative ${osName()}: the Vector panel's editor fetched through the engine and started (ready in ${ms} ms); ${LOGO} opened by the bot, a rectangle added, CreativeSave to Logo-out.svg said "${saved.text.slice(0, 60)}": the new file is an .svg with ${now} shapes (${was} before), ${LOGO} on disk unchanged, no unsaved dot after; a picture (${picture})`;
  })();
}

/** How the drawing's first artboard lies in Vector's canvas, in the panel's points, as the editor itself says. */
async function artboardIn(ctx: ExampleCtx): Promise<{ zoom: number; room: { w: number; h: number }; left: number; top: number; w: number; h: number } | undefined> {
  const got = await inLayer<string>(ctx, `(async () => {
    const [ui, doc] = [await window.vectorcraft.inspect(), await window.vectorcraft.docInspect()], a = doc.artboards[0], [, , w, h] = ui.canvasRect, z = ui.view.zoom;
    return JSON.stringify({ zoom: z, room: { w, h }, left: w / 2 + (a.x - ui.view.center.x) * z, top: h / 2 + (a.y - ui.view.center.y) * z, w: a.width * z, h: a.height * z });
  })()`);
  return got === undefined ? undefined : JSON.parse(got.value);
}

/** Vector: the whole artboard fits until the person zooms. */
export async function creativeVectorFitStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("vector-fit", async () => {
    const folder = need();
    writeFileSync(join(folder, "Fit.svg"), smallSvg("Fit"));
    await editorUp(ctx, VECTOR);
    const opened = await tool(ctx, "CreativeOpen", { path: await treePath(ctx, "Fit.svg"), app: "vector", discard: true });
    if (!opened.text.startsWith("Opened")) fail(`CreativeOpen: ${opened.text.slice(0, 200)}`);
    await named(ctx, VECTOR, "Fit.svg");
    let last = "";
    /** The whole artboard in sight, and as large as its room lets it be. */
    const whole = async (where: string, asked: (at: NonNullable<Awaited<ReturnType<typeof artboardIn>>>) => boolean) => {
      const at = await until(`the whole artboard ${where}`, 20_000, async () => {
        const at = await artboardIn(ctx);
        last = JSON.stringify(at) ?? "Vector doesn't say how its drawing lies";
        if (at === undefined) return undefined;
        const inside = at.left >= 0 && at.top >= 0 && at.left + at.w <= at.room.w && at.top + at.h <= at.room.h;
        return asked(at) && inside && (at.w > 0.85 * at.room.w || at.h > 0.7 * at.room.h) ? at : undefined;
      }, async () => last);
      out(`fit ${where}: ${last}`);
      return at;
    };
    const beside = await whole("beside the conversation", () => true);
    await fillWindow(ctx, true);
    const full = await whole("over the whole window", (at) => at.room.w > beside.room.w + 50);
    await fillWindow(ctx, false);
    await whole("beside the conversation again", (at) => Math.abs(at.room.w - beside.room.w) < 2);
    if (full.zoom <= beside.zoom) fail(`the drawing is no larger over the whole window (${full.zoom}) than beside the conversation (${beside.zoom})`);
    // Two stops: the first can be a hair above the fitted size.
    for (let i = 0; i < 2; i++) await tool(ctx, "CreativeExecute", { app: "vector", command: "view.zoomIn" });
    const chosen = await until("the chosen zoom", 10_000, async () => { const at = await artboardIn(ctx); return at !== undefined && at.zoom > beside.zoom * 1.1 ? at.zoom : undefined; });
    await fillWindow(ctx, true);
    const kept = await until("the wider canvas", 20_000, async () => { const at = await artboardIn(ctx); return at !== undefined && at.room.w > beside.room.w + 50 ? at : undefined; });
    await fillWindow(ctx, false);
    out(`fit chosen=${chosen} kept=${kept.zoom}`);
    if (Math.abs(kept.zoom / chosen - 1) > 0.001) fail(`the chosen zoom ${chosen} became ${kept.zoom} when the panel changed`);
    return `creative ${osName()}: Vector showed the whole artboard beside the conversation (${Math.round(beside.room.w)} px, zoom ${beside.zoom.toFixed(2)}) and over the window (${Math.round(full.room.w)} px, ${full.zoom.toFixed(2)}); a zoom of ${chosen.toFixed(2)} chosen then stayed`;
  })();
}

/** Row 3: an .ai, an .eps and a .pdf in Vector are never saved in place. */
export async function creativeRefusalStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("refusal", async () => {
    const folder = need();
    await editorUp(ctx, VECTOR);
    const lines: string[] = [];
    for (const [name, required] of [[ART_PDF, true], [ART_AI, false], [ART_EPS, false]] as const) {
      const path = await treePath(ctx, name);
      const before = bytesOf(join(folder, name));
      const opened = await tool(ctx, "CreativeOpen", { path, app: "vector", discard: true }, true);
      if (opened.isError || !opened.text.startsWith("Opened")) {
        // The editor's own word: it didn't show the file as a document. A .pdf must open (the probe's did); the others are told.
        out(`${name} open_failed=${opened.text.slice(0, 200)}`);
        if (required) fail(`${name} wasn't opened in Vector: ${opened.text.slice(0, 200)}`);
        lines.push(`${name}: NOT ASSERTED (the editor didn't open it: ${opened.text.slice(0, 80)})`);
        continue;
      }
      await named(ctx, VECTOR, name);
      const own = await tool(ctx, "CreativeSave", { app: "vector", path }, true);
      out(`${name} in_place_refused=${own.isError}`);
      if (!own.isError) fail(`CreativeSave to ${name}'s own path wasn't refused`);
      if (!same(before, bytesOf(join(folder, name)))) fail(`${name} on disk changed though its save was refused`);
      const svg = await treePath(ctx, `${name}.out.svg`);
      const ok = await tool(ctx, "CreativeSave", { app: "vector", path: svg });
      if (!ok.text.startsWith("Saved")) fail(`Save as .svg of ${name}: ${ok.text.slice(0, 200)}`);
      const text = new TextDecoder().decode(bytesOf(join(folder, `${name}.out.svg`)));
      if (!/<svg[\s>]/.test(text)) fail(`the Save as of ${name} isn't an .svg`);
      if (!same(before, bytesOf(join(folder, name)))) fail(`${name} on disk changed after the Save as`);
      lines.push(`${name}: in-place save refused, original byte-identical (${sha(before)}), Save as .svg written`);
    }
    return `creative ${osName()}: ${lines.join("; ")}`;
  })();
}

/** Row 4: an .svg's Save as…: the sheet, the same file overwritten; then the bot's save to the same path. */
export async function creativeSvgStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("svg", async () => {
    const folder = need();
    await editorUp(ctx, VECTOR);
    const file = join(folder, LOGO2);
    const before = bytesOf(file);
    const opened = await tool(ctx, "CreativeOpen", { path: await treePath(ctx, LOGO2), app: "vector", discard: true });
    if (!opened.text.startsWith("Opened")) fail(`CreativeOpen: ${opened.text.slice(0, 200)}`);
    await named(ctx, VECTOR, LOGO2);
    await tool(ctx, "CreativeExecute", { app: "vector", command: "shape.rectangle", params: { x: 30, y: 30, width: 50, height: 30 } });
    const answers = join(ctx.root, UNIT_FILE_PICKS);
    writeFileSync(answers, `save=${file}\n`);
    try {
      await pressInLayer(ctx, "the file's menu", `${VECTOR.root} [data-quiet-file]`);
      await pressInLayer(ctx, "the panel's Save as…", `[data-creative-save-as]`);
      const sheet = await until("the Save as sheet", 20_000, async () => (await inLayer<string>(ctx, "(document.querySelector('[data-creative-sheet] p') || {}).textContent || ''"))?.value);
      out(`sheet_text=${sheet}`);
      const want = "The artwork is kept; the file's markup is rewritten: shapes, transforms, layers and ids may change";
      if (sheet !== want) fail(`the sheet says ${JSON.stringify(sheet)}`);
      await pressInLayer(ctx, "the sheet's Continue", "[data-creative-sheet] button", "Continue");
      await until("the Save as's note", 60_000, async () => {
        const n = (await inLayer<string>(ctx, `(document.querySelector('${VECTOR.root} [data-creative-note]') || {}).textContent || ''`))?.value;
        return n !== undefined && /^(Saved|Not saved)/.test(n) ? n : undefined;
      });
    } finally {
      writeFileSync(answers, "");
    }
    const after = bytesOf(file);
    const text = new TextDecoder().decode(after);
    out(`logo2 before_sha=${sha(before)} after_sha=${sha(after)} is_svg=${/<svg[\s>]/.test(text)} shapes=${shapeCount(text)}`);
    if (same(before, after)) fail(`${LOGO2} wasn't overwritten by its Save as…`);
    if (!/<svg[\s>]/.test(text)) fail("the overwritten file isn't an .svg");
    // The bot's save to the same path: the same file, overwritten again (with the notice in its answer).
    await tool(ctx, "CreativeExecute", { app: "vector", command: "shape.rectangle", params: { x: 60, y: 60, width: 30, height: 30 } });
    const bot = await tool(ctx, "CreativeSave", { app: "vector", path: await treePath(ctx, LOGO2) });
    const again = bytesOf(file);
    out(`logo2 bot_sha=${sha(again)} notice_in_answer=${bot.text.includes("markup is rewritten")}`);
    if (same(after, again)) fail("the bot's save to the same path didn't overwrite the file");
    if (!bot.text.includes("markup is rewritten")) fail("the bot's answer carries no markup notice (every .svg Vector writes says it)");
    return `creative ${osName()}: the .svg's Save as… showed the sheet word for word and Continue wrote over ${LOGO2} (${sha(before)} → ${sha(after)}); the bot's CreativeSave to the same path overwrote it again (${sha(again)}) and said the markup is rewritten`;
  })();
}

/** Row 5: open B over an edited A in each panel. */
export async function creativeDiscardStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("discard", async () => {
    need();
    const lines: string[] = [];
    for (const [p, app, a, b, edit] of [[PDF, "pdf", PLAN, PLAN2, { command: "page.rotate_ccw" }], [VECTOR, "vector", LOGO, LOGO2, { command: "shape.rectangle", params: { x: 20, y: 20, width: 40, height: 30 } }]] as const) {
      await editorUp(ctx, p);
      const open = async (name: string, discard?: boolean) => tool(ctx, "CreativeOpen", { path: await treePath(ctx, name), app, ...(discard ? { discard: true } : {}) }, true);
      const first = await open(a, true);
      if (first.isError) fail(`CreativeOpen ${a}: ${first.text.slice(0, 200)}`);
      await named(ctx, p, a);
      if (app === "pdf") await editPdf(ctx);
      else await tool(ctx, "CreativeExecute", { app, ...edit });
      await until(`the unsaved dot in ${p.title}`, 30_000, async () => ((await dirtyDot(ctx, p)) ? true : undefined));
      const refused = await open(b);
      const want = `${a} has unsaved changes. Save it first, or pass discard: true`;
      out(`${p.key} refused=${refused.isError} text=${refused.text.slice(0, 200)}`);
      if (!refused.isError || refused.text !== want) fail(`opening ${b} over the edited ${a}: expected the refusal ${JSON.stringify(want)}, got ${JSON.stringify(refused.text.slice(0, 200))}`);
      if ((await nameIn(ctx, p)) !== a) fail(`the panel's name moved to ${await nameIn(ctx, p)} though the open was refused`);
      const done = await open(b, true);
      if (done.isError || !done.text.startsWith("Opened")) fail(`CreativeOpen ${b} with discard: ${done.text.slice(0, 200)}`);
      await named(ctx, p, b);
      const ui = await tool(ctx, "CreativeInspect", { app, what: "ui" });
      let docs = ui.text;
      try { const j = JSON.parse(answerOf(ui.text)) as { documents?: unknown }; if (j.documents !== undefined) docs = JSON.stringify(j.documents); } catch { /* the whole text is read */ }
      out(`${p.key} editor_documents=${docs.slice(0, 300)}`);
      if (!docs.includes(b)) fail(`the editor's list doesn't hold ${b}: ${docs.slice(0, 200)}`);
      if (docs.includes(a)) fail(`the editor's list still holds ${a}: ${docs.slice(0, 200)}`);
      lines.push(`${p.title}: ${b} over the edited ${a} refused, then opened with discard, the editor's list holds ${b} and not ${a}`);
    }
    return `creative ${osName()}: ${lines.join("; ")}`;
  })();
}

/** Row 6: the Files preview: .pdf offers Open in PDF; .svg offers nothing of the plugin's. */
export async function creativePreviewStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("preview", async () => {
    need();
    await selectInFiles(ctx, PLAN);
    await until("the .pdf's preview", 20_000, async () => ((await inLayerHas(ctx, "[data-creative-preview=pdfcraft]")) ? true : undefined));
    out("pdf_preview=Open in PDF offered");
    await selectInFiles(ctx, LOGO);
    await sleep(2000);
    // The stock preview stays: no plugin PREVIEW draws for an .svg (a way in from `file.open` sits in its own row).
    const svg = (await inLayer<boolean>(ctx, "!!document.querySelector('[data-creative-preview]:not([data-creative-open])')")) !== undefined;
    out(`svg_preview_from_creative=${svg}`);
    if (svg) fail("the plugin offers a preview for an .svg (the stock preview must stay)");
    // ...and the stock preview is what shows: the Files panel's preview region for this file is there, drawn by the app.
    const stock = await inTreeHas(ctx, ".cl-files__preview");
    out(`svg_stock_preview_shown=${stock}`);
    if (!stock) fail("the Files panel shows no preview region for the .svg");
    // An .ai has no preview of the plugin's, but Files offers its way in: "Open in Vector", pressed.
    await selectInFiles(ctx, ART_AI);
    const aiPreview = (await inLayer<boolean>(ctx, "!!document.querySelector('[data-creative-preview]:not([data-creative-open])')")) !== undefined;
    out(`ai_preview_from_creative=${aiPreview}`);
    if (aiPreview) fail("the plugin offers a preview for an .ai (only the PDF has one)");
    await pressInLayer(ctx, "the Files panel's Open in Vector for the .ai", "[data-creative-open][data-creative-preview=vectorcraft] button", "Open in Vector", 30_000);
    out("ai_open_with=Open in Vector pressed");
    await editorUp(ctx, VECTOR);
    await named(ctx, VECTOR, ART_AI);
    return `creative ${osName()}: the Files preview of ${PLAN} offered "Open in PDF"; the previews of ${LOGO} and ${ART_AI} offered none of the plugin's, and the Files panel's "Open in Vector" for ${ART_AI} opened it in the Vector panel`;
  })();
}

/** Row 7: the shell's close question follows the editor's unsaved report; closing and opening again restarts the editor. */
export async function creativeCloseStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("close", async () => {
    need();
    const lines: string[] = [];
    for (const [p, app, name, edit, save] of [
      [PDF, "pdf", PLAN, { command: "page.rotate_ccw" }, {}],
      [VECTOR, "vector", LOGO, { command: "shape.rectangle", params: { x: 25, y: 25, width: 30, height: 20 } }, { path: await treePath(ctx, "Logo-close.svg") }],
    ] as const) {
      // A fresh editor: not whatever the rows before left open in it.
      await closePanel(ctx, p);
      await editorUp(ctx, p);
      const opened = await tool(ctx, "CreativeOpen", { path: await treePath(ctx, name), app, discard: true });
      if (!opened.text.startsWith("Opened")) fail(`CreativeOpen ${name}: ${opened.text.slice(0, 200)}`);
      await named(ctx, p, name);
      if (app === "pdf") await editPdf(ctx);
      else await tool(ctx, "CreativeExecute", { app, ...edit });
      await until(`the unsaved dot in ${p.title}`, 30_000, async () => ((await dirtyDot(ctx, p)) ? true : undefined));
      // Closed with unsaved work: the shell asks.
      await togglePanel(ctx, p, 10_000);
      const asked = await until("the shell's close question", 15_000, async () => ((await inTreeHas(ctx, "[data-close-confirm]")) ? true : undefined)).then(() => true, () => false);
      out(`${p.key} close_asked_with_unsaved=${asked}`);
      if (!asked) fail(`closing the ${p.title} panel with unsaved work didn't ask`);
      await pressInTree(ctx, "Keep open", "[data-close-confirm] button", "Keep open", 10_000);
      if (!(await isOpen(ctx, p))) fail(`"Keep open" closed the ${p.title} panel`);
      // Saved: no stale question.
      const saved = await tool(ctx, "CreativeSave", { app, ...save });
      if (!saved.text.startsWith("Saved")) fail(`CreativeSave: ${saved.text.slice(0, 200)}`);
      await until(`the unsaved dot gone in ${p.title}`, 30_000, async () => ((await dirtyDot(ctx, p)) ? undefined : true));
      await sleep(1500);
      await togglePanel(ctx, p, 10_000);
      await sleep(1500);
      const stale = await inTreeHas(ctx, "[data-close-confirm]");
      out(`${p.key} close_asked_after_save=${stale}`);
      if (stale) fail(`closing the ${p.title} panel after a save still asked about unsaved changes (a stale question)`);
      if (await isOpen(ctx, p)) fail(`the ${p.title} panel didn't close after its save`);
      // Opened again: the editor starts again (its download is there).
      await openPanel(ctx, p);
      await until(`the ${p.title} editor started again`, 3 * 60_000, async () => ((await stateOf(ctx, p))?.value === "ready" ? true : undefined), async () => `state ${(await stateOf(ctx, p))?.value ?? "no frame"}`);
      lines.push(`${p.title}: closed with unsaved work it asked (Keep open kept it), after a save it didn't ask and closed, and opened again its editor was ready`);
    }
    return `creative ${osName()}: ${lines.join("; ")}`;
  })();
}

// ---- the Design panel's rows ----

/** A shape added by the bot and named, in whatever the document has (a frame of its own when it has none to hold it). */
/** The library's own page: PDF and Vector only look. */
export async function creativeViewStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("view", async () => {
    need();
    const session = (await ensureCodingSession(ctx, { withFile: true })) ?? fail("no coding session");
    // Back to the session however it went: the rows after this one begin there.
    const back = () => toCodingSession(ctx.cdp, session, (what, selector, text, ms) => pressInTree(ctx, what, selector, text, ms));
    const said = await showsInLibrary(ctx, session, PLUGIN_ID, [
      { name: "Made-plan.pdf", bytes: onePagePdf("LIBRARY PDF"), view: "[data-creative-view=pdfcraft]" },
      { name: "Made-mark.eps", bytes: smallEps(), view: "[data-creative-view=vectorcraft]" },
    ]).catch(async (e: unknown) => { await back().catch(() => undefined); throw e; });
    out(`library ${said}`);
    await back();
    return `creative ${osName()}: ${said}`;
  })();
}

/** A PDF of the person's own renamed in its editor on the library's page. */
export async function creativeLibraryNameStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("library-name", async () => {
    need();
    const session = (await ensureCodingSession(ctx, { withFile: true })) ?? fail("no coding session");
    // Back to the session however it went: the rows after this one begin there.
    const back = () => toCodingSession(ctx.cdp, session, (what, selector, text, ms) => pressInTree(ctx, what, selector, text, ms));
    const said = await renamesInLibrary(ctx, {
      plugin: PLUGIN_ID, app: "pdfcraft", name: "Plan one", to: "Plan für alle", taken: "Plan taken", ext: "pdf", bytes: onePagePdf("LIBRARY NAME"),
      edit: 'window.pdfcraft.execute("page.insert_blank", {})', has: (b) => new TextDecoder("latin1").decode(b.subarray(0, 5)) === "%PDF-",
    }).catch(async (e: unknown) => { await back().catch(() => undefined); throw e; });
    out(`library ${said}`);
    await back();
    return `creative ${osName()}: ${said}`;
  })();
}

/** The person's save key in PDF and in Vector. */
export async function creativeKeyStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("save-key", async () => {
    const folder = need();
    const lines: string[] = [];
    const common = (p: PanelSel, app: string) => ({
      label: p.key, plugin: PLUGIN_ID, canvas: `${p.root} canvas`, out, picks: join(ctx.root, UNIT_FILE_PICKS),
      open: async (name: string) => {
        await editorUp(ctx, p);
        const opened = await tool(ctx, "CreativeOpen", { path: await treePath(ctx, name), app, discard: true });
        if (!opened.text.startsWith("Opened")) fail(`CreativeOpen ${name}: ${opened.text.slice(0, 200)}`);
        await named(ctx, p, name);
      },
      dirty: () => dirtyDot(ctx, p),
      close: async () => {
        await sleep(700);
        await togglePanel(ctx, p, 20_000);
        await until(`the ${p.title} panel closed`, 20_000, async () => {
          if (await inTreeHas(ctx, "[data-close-confirm]")) fail(`closing the ${p.title} panel asked about unsaved changes after a save`);
          return (await isOpen(ctx, p)) ? undefined : true;
        });
      },
      note: async () => (await inLayer<string>(ctx, `(document.querySelector('${p.root} [data-creative-note]') || {}).textContent || ''`))?.value ?? "",
    });
    const plan = join(folder, "Key-plan.pdf");
    writeFileSync(plan, onePagePdf("KEY PLAN"));
    lines.push(await savedByKey(ctx, {
      ...common(PDF, "pdf"), file: plan, as: join(folder, "Key-plan-as.pdf"),
      edit: async (mark) => {
        await tool(ctx, "CreativeExecute", { app: "pdf", command: "page.insert_blank" });
        await until(`the unsaved dot after a page was added (${mark})`, 20_000, async () => ((await dirtyDot(ctx, PDF)) ? true : undefined));
      },
      holds: async () => {
        const said = (await tool(ctx, "CreativeRequest", { app: "pdf", method: "ui.state" })).text;
        return `pages=${/"pages":\s*(\d+)/.exec(said)?.[1] ?? fail(`the PDF editor doesn't say how many pages it shows: ${said.slice(0, 200)}`)}`;
      },
    }));
    const logo = join(folder, "Key-logo.svg");
    writeFileSync(logo, smallSvg("Key logo"));
    let at = 10;
    lines.push(await savedByKey(ctx, {
      ...common(VECTOR, "vector"), file: logo, as: join(folder, "Key-logo-as.svg"), third: join(folder, "Key-logo-third.svg"), asksFirst: true,
      edit: async (mark) => {
        at += 12;
        await tool(ctx, "CreativeExecute", { app: "vector", command: "shape.rectangle", params: { x: at, y: at, width: 20, height: 10 } });
        await until(`the unsaved dot after a rectangle was added (${mark})`, 20_000, async () => ((await dirtyDot(ctx, VECTOR)) ? true : undefined));
      },
      asked: async () => {
        await until("the Save as sheet", 20_000, async () => (await inLayer<string>(ctx, "(document.querySelector('[data-creative-sheet] p') || {}).textContent || ''"))?.value);
        await pressInLayer(ctx, "the sheet's Continue", "[data-creative-sheet] button", "Continue");
      },
      holds: async (file) => `shapes=${shapeCount(new TextDecoder().decode(bytesOf(file)))}`,
    }));
    return `creative ${osName()}: ${lines.join("; ")}`;
  })();
}

/** The panel fills the window, or stands beside the conversation again (MOSS's own button). */
async function fillWindow(ctx: ExampleCtx, on: boolean): Promise<void> {
  if ((await inTreeHas(ctx, "[data-panel-full]")) === on) return;
  await pressInTree(ctx, "the button that fills the window with the panel", "[data-panel-expand]");
  await until(`the panel ${on ? "over the whole window" : "beside the conversation"}`, 10_000, async () => ((await inTreeHas(ctx, "[data-panel-full]")) === on ? true : undefined));
}

/** Where a stroke has room in the PDF editor: the middle of the part of the page in sight, in the canvas's own points. An editor whose
 *  own panels leave the page no room puts them away first. */
async function pageMiddle(ctx: ExampleCtx): Promise<{ x: number; y: number }> {
  let said = "";
  let away = false;
  return until("a page in sight with room for the stroke", 30_000, async () => {
    said = (await tool(ctx, "CreativeRequest", { app: "pdf", method: "ui.state" })).text;
    const rect = (of: RegExp) => of.exec(said)?.[1]?.split(",").map(Number);
    const [page, view] = [rect(/"pages_on_screen":\s*\[\s*\{[^}]*?"rect":\s*\[([^\]]+)\]/), rect(/"viewport":\s*\[([^\]]+)\]/)];
    out(`stroke page=${page?.map(Math.round).join(",") ?? "not in sight"} view=${view?.map(Math.round).join(",") ?? "none"}`);
    if (page?.length === 4 && view?.length === 4) {
      const [x0, y0, x1, y1] = [Math.max(page[0]!, view[0]!), Math.max(page[1]!, view[1]!), Math.min(page[2]!, view[2]!), Math.min(page[3]!, view[3]!)];
      if (x1 - x0 > STROKE.dx + 60 && y1 - y0 > STROKE.dy + 160) return { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
    }
    if (!away) await tool(ctx, "CreativeExecute", { app: "pdf", command: "view.toggle_interface" });
    away = true;
    return undefined;
  }, async () => `the editor said ${said.slice(0, 600)}`);
}

/** A stroke by real mouse input over the panel's canvas, its middle at `middle` (the canvas's own unless given), held still halfway for
 *  longer than the panel's own look at its editor (every 2 s), as a person does who thinks while they sign. */
async function strokeWithPause(ctx: ExampleCtx, p: PanelSel, middle?: { x: number; y: number }): Promise<void> {
  const at = await until(`the ${p.title} canvas`, 20_000, async () => {
    for (const d of await layerDocs(ctx.cdp, PLUGIN_ID)) {
      const box = (await ctx.cdp.evaluate(d.session, `(() => { const r = document.querySelector('${p.root} canvas')?.getBoundingClientRect(); return r && r.width > 0 ? { x: r.x, y: r.y, w: r.width, h: r.height } : null; })()`).catch(() => null)) as { x: number; y: number; w: number; h: number } | null;
      if (box !== null) return { session: d.session, x: box.x + (middle?.x ?? box.w / 2), y: box.y + (middle?.y ?? box.h / 2) };
    }
    return undefined;
  });
  const point = (share: number) => ({ x: at.x + (share - 0.5) * STROKE.dx, y: at.y + (share - 0.5) * STROKE.dy });
  const mouse = (type: string, share: number, buttons: number) => ctx.cdp.send("Input.dispatchMouseEvent", { type, ...point(share), button: type === "mouseMoved" && buttons === 0 ? "none" : "left", buttons, clickCount: type === "mouseMoved" ? 0 : 1 }, at.session);
  await mouse("mouseMoved", 0, 0);
  await sleep(200);
  await mouse("mousePressed", 0, 1);
  for (let i = 1; i <= 20; i++) {
    await sleep(40);
    await mouse("mouseMoved", i / 20, 1);
    if (i === 10) await sleep(5_000);
  }
  await sleep(200);
  await mouse("mouseReleased", 1, 0);
}

/** The lines an SVG draws (a straight stroke may be written as any of the three), each as points along it, by the browser's own reading. */
async function pathsOf(ctx: ExampleCtx, svg: string): Promise<{ d: string; points: [number, number][] }[]> {
  const said = await inLayer<string>(ctx, `(() => {
    const s = document.importNode(new DOMParser().parseFromString(${JSON.stringify(svg)}, "image/svg+xml").documentElement, true);
    s.style.cssText = "position:absolute;left:-9999px;top:0";
    document.body.append(s);
    try {
      return JSON.stringify([...s.querySelectorAll("path, line, polyline")].map((p) => ({ d: ["d", "points", "x1", "y1", "x2", "y2"].map((n) => p.getAttribute(n) || "").join(" "), points: Array.from({ length: 81 }, (_, i) => { const q = p.getPointAtLength(p.getTotalLength() * i / 80); return [q.x, q.y]; }) })));
    } finally { s.remove(); }
  })()`);
  return JSON.parse(said?.value ?? "[]") as { d: string; points: [number, number][] }[];
}

/** Row: the pointer a person holds down is theirs, also while MOSS waits for the editor (vendor/craft/nudge.ts). */
export async function creativeStrokeStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("stroke", async () => {
    const folder = need();
    const openIn = async (p: PanelSel, app: string, name: string) => {
      await editorUp(ctx, p);
      const opened = await tool(ctx, "CreativeOpen", { path: await treePath(ctx, name), app, discard: true });
      if (!opened.text.startsWith("Opened")) fail(`CreativeOpen ${name}: ${opened.text.slice(0, 200)}`);
      await named(ctx, p, name);
    };
    const judge = (p: PanelSel, points: [number, number][]) => {
      out(`stroke ${p.key} points=${points.length} ${points.slice(0, 40).map((q) => q.map((n) => n.toFixed(1)).join(",")).join(" ").slice(0, 500)}`);
      const stray = strayFrom(points);
      if (stray !== undefined) fail(`${p.title}: the stroke isn't the one that was drawn: ${stray}`);
    };
    // A page as large as the panel, so the whole stroke is on it (its size has as many digits as the small one's: the offsets stay).
    const sheet = join(folder, "Stroke.pdf");
    writeFileSync(sheet, new TextEncoder().encode(new TextDecoder().decode(onePagePdf("STROKE")).replace("[0 0 220 160]", "[0 0 600 800]")));
    await openIn(PDF, "pdf", "Stroke.pdf");
    await tool(ctx, "CreativeExecute", { app: "pdf", command: "comment.ink" });
    await strokeWithPause(ctx, PDF, await pageMiddle(ctx));
    await until("the unsaved dot after the stroke", 20_000, async () => ((await dirtyDot(ctx, PDF)) ? true : undefined));
    const kept = await tool(ctx, "CreativeSave", { app: "pdf" });
    if (!kept.text.startsWith("Saved")) fail(`CreativeSave of the PDF: ${kept.text.slice(0, 200)}`);
    const ink = inkOf(bytesOf(sheet));
    judge(PDF, ink);

    writeFileSync(join(folder, "Stroke.svg"), smallSvg("Stroke"));
    await openIn(VECTOR, "vector", "Stroke.svg");
    const copy = async (name: string): Promise<string> => {
      const said = await tool(ctx, "CreativeSave", { app: "vector", path: await treePath(ctx, name) });
      if (!said.text.startsWith("Saved")) fail(`CreativeSave ${name}: ${said.text.slice(0, 200)}`);
      return new TextDecoder().decode(bytesOf(join(folder, name)));
    };
    const before = new Set((await pathsOf(ctx, await copy("Stroke-before.svg"))).map((q) => q.d));
    await tool(ctx, "CreativeExecute", { app: "vector", command: "tool.select", params: { tool: "pencil" } });
    await fillWindow(ctx, true);
    await strokeWithPause(ctx, VECTOR);
    await until("the unsaved dot after the stroke", 20_000, async () => ((await dirtyDot(ctx, VECTOR)) ? true : undefined));
    await fillWindow(ctx, false);
    const drawn = (await pathsOf(ctx, await copy("Stroke-after.svg"))).filter((q) => !before.has(q.d));
    if (drawn.length !== 1) fail(`Vector: one stroke was drawn and the file has ${drawn.length} new lines`);
    judge(VECTOR, drawn[0]!.points);
    return `creative ${osName()}: a stroke with a 5 s pause in it is in the file as it was drawn: PDF (${ink.length} points) and Vector (one path)`;
  })();
}

/** A page photographed on a table and nothing else in the file: no word of it is text. */
async function scannedPdf(ctx: ExampleCtx, heading: string, lines: readonly string[]): Promise<{ bytes: Uint8Array; /** Where the heading and the last line begin, in points from the page's left. */ from: { first: number; last: number }; /** From the heading's first letter to the last line's last, in shares of the page: how far a line goes is the system's font. */ drag: { x: number; y: number }[] }> {
  const made = await inLayer<string>(ctx, `(() => {
    const c = Object.assign(document.createElement("canvas"), { width: 1240, height: 1604 }), g = c.getContext("2d");
    g.fillStyle = "#4a443d"; g.fillRect(0, 0, c.width, c.height);
    g.translate(120, 150); g.rotate(-0.035);
    g.fillStyle = "#f1eee6"; g.fillRect(0, 30, 1000, 1330);
    g.fillStyle = "#26241f"; g.font = "bold 58px sans-serif"; g.fillText(${JSON.stringify(heading)}, 80, 160);
    g.font = "32px sans-serif";
    ${JSON.stringify(lines)}.forEach((line, i) => g.fillText(line, 80, 270 + i * 64));
    // The middle of the letters' height, as the page is turned.
    const at = (x, y) => (120 + x * Math.cos(0.035) + y * Math.sin(0.035)) * 612 / 1240, down = 258 + ${lines.length - 1} * 64;
    const spot = (x, y) => ({ x: at(x, y) / 612, y: (150 - x * Math.sin(0.035) + y * Math.cos(0.035)) / 1604 });
    return JSON.stringify({ jpeg: c.toDataURL("image/jpeg", 0.9).split(",")[1], from: { first: at(80, 140), last: at(80, down) }, drag: [spot(90, 140), spot(76 + g.measureText(${JSON.stringify(lines.at(-1)!)}).width, down)] });
  })()`);
  const scan = JSON.parse(made?.value ?? fail("no picture of the page")) as { jpeg: string; from: { first: number; last: number }; drag: { x: number; y: number }[] };
  const jpeg = Buffer.from(scan.jpeg, "base64");
  const draw = "q 612 0 0 792 0 0 cm /Scan Do Q";
  const objects = [
    Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"),
    Buffer.from("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
    Buffer.from("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /XObject << /Scan 5 0 R >> >> >>"),
    Buffer.from(`<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`),
    Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width 1240 /Height 1604 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`), jpeg, Buffer.from("\nendstream")]),
  ];
  const parts: Buffer[] = [Buffer.from("%PDF-1.7\n")];
  const offsets: number[] = [];
  const at = () => parts.reduce((n, b) => n + b.length, 0);
  objects.forEach((o, i) => { offsets.push(at()); parts.push(Buffer.from(`${i + 1} 0 obj\n`), o, Buffer.from("\nendobj\n")); });
  const xref = at();
  parts.push(Buffer.from(`xref\n0 6\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`));
  return { bytes: new Uint8Array(Buffer.concat(parts)), from: scan.from, drag: scan.drag };
}

/** Where each piece of text on the file's first page begins, in points from the page's left: a word, or a line whose words stand close. */
async function wordsFrom(file: string): Promise<{ word: string; from: number }[]> {
  const { getDocumentProxy } = await import("../../packages/core/node_modules/unpdf");
  const page = await (await getDocumentProxy(new Uint8Array(readFileSync(file)))).getPage(1);
  return ((await page.getTextContent()).items as { str?: string; transform?: number[] }[]).flatMap((i) => (i.str?.trim() ? [{ word: i.str.trim(), from: i.transform?.[4] ?? NaN }] : []));
}

/** A page of the PDF in sight, in points of the window: `at(x, y)` is a place on it by shares of its width and height. */
async function pagePlace(ctx: ExampleCtx): Promise<{ session: string; canvas: string; at(x: number, y: number): { x: number; y: number } }> {
  // Asked in the page itself, once the canvas has kept its size: while a tool's card is open a panel that fills a narrow window steps
  // back beside the conversation, so what a tool says of the page's place holds only until its card closes.
  let canvas = "";
  let since = Date.now();
  return until("the page in sight, the panel at rest", 30_000, async () => {
    const now = await canvasPlace(ctx);
    if (now === undefined) return undefined;
    if (now.value !== canvas) [canvas, since] = [now.value, Date.now()];
    if (Date.now() - since < 1_500) return undefined;
    // The editor answers on a frame, and draws one when the pointer moves.
    const said = String(await ctx.cdp.evaluate(now.session, `(async () => {
      const c = document.querySelector('${PDF.root} canvas'), r = c.getBoundingClientRect();
      const wake = setInterval(() => c.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: r.x + 5, clientY: r.y + 5, pointerType: "mouse" })), 50);
      try { return JSON.stringify(await Promise.race([window.pdfcraft.request("ui.state"), new Promise((_, no) => setTimeout(() => no(new Error("no answer")), 5000))])); } finally { clearInterval(wake); }
    })()`).catch(() => ""));
    const page = /"pages_on_screen":\s*\[\s*\{[^}]*?"rect":\s*\[([^\]]+)\]/.exec(said)?.[1]?.split(",").map(Number);
    if (page?.length !== 4 || page[2]! - page[0]! < 200) return undefined;
    if ((await canvasPlace(ctx))?.value !== canvas) return undefined;
    const [x0, y0] = canvas.split(" ").map(Number) as [number, number];
    return { session: now.session, canvas, at: (x: number, y: number) => ({ x: x0 + page[0]! + (page[2]! - page[0]!) * x, y: y0 + page[1]! + (page[3]! - page[1]!) * y }) };
  });
}

/** Where the PDF canvas is: left, top, width and height. */
const canvasPlace = (ctx: ExampleCtx): Promise<{ session: string; value: string } | undefined> =>
  inLayer<string>(ctx, `(() => { const r = document.querySelector('${PDF.root} canvas')?.getBoundingClientRect(); return r && r.width > 0 ? [r.x, r.y, r.width, r.height].join(" ") : ""; })()`);

/** What a PDF reader that isn't the editor's finds as text in a file: macOS's own on a Mac, Mozilla's elsewhere. */
async function readsAsText(file: string): Promise<string> {
  if (process.platform !== "darwin") {
    const { extractText } = await import("../../packages/core/node_modules/unpdf");
    return (await extractText(new Uint8Array(readFileSync(file)), { mergePages: true })).text.replace(/\s+/g, " ").trim();
  }
  const r = spawnSync("xcrun", ["swift", "-e", `import PDFKit; print(PDFDocument(url: URL(fileURLWithPath: "${file}"))?.string ?? "")`], { encoding: "utf8", timeout: 170_000 });
  if (r.status !== 0) fail(`macOS's PDF reader: ${(r.stderr ?? "").slice(-300)}`);
  return r.stdout.replace(/\s+/g, " ").trim();
}

/** Row: Recognize Text in the PDF panel is the computer's own text recognition (plugins/creative/host/read.ts).
 *  What it does NOT prove: a Mac with a neural engine, which a person's has and GitHub's virtual one hasn't. There macOS prepares its reader at the
 *  first page, for up to a minute, and has to keep that in the plugin's own folder (`programIn`); without that folder it read no page on a real Mac
 *  while this row's Mac read them all. That case is tried by hand, in a copy of MOSS on a real Mac. */
export async function creativeReadStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("read", async () => {
    const file = join(need(), "Scan.pdf");
    const [heading, words] = ["Größere Äpfel für Müller", ["The gate stays open until eight in summer.", "Seeds are shared on the first Sunday."]];
    await editorUp(ctx, PDF);
    const scan = await scannedPdf(ctx, heading, words);
    writeFileSync(file, scan.bytes);
    const open = async () => {
      const opened = await tool(ctx, "CreativeOpen", { path: await treePath(ctx, "Scan.pdf"), app: "pdf", discard: true });
      if (!opened.text.startsWith("Opened")) fail(`CreativeOpen Scan.pdf: ${opened.text.slice(0, 200)}`);
      await named(ctx, PDF, "Scan.pdf");
    };
    await open();
    const ask = () => tool(ctx, "CreativeExecute", { app: "pdf", command: "ocr.recognize" }, true);
    if (process.platform === "linux" && Bun.which("tesseract") === null) {
      await sleep(5_000);
      const said = await ask();
      out(`read offered=${!said.isError} said=${said.text.slice(0, 160)}`);
      if (!said.isError) fail("Recognize Text is offered where the computer has no text recognition of its own");
      return `creative ${osName()}: Recognize Text isn't offered, as this computer has no text recognition of its own`;
    }
    const before = await readsAsText(file);
    out(`read before=${JSON.stringify(before)}`);
    if (before !== "") fail(`the scan already holds text: ${before.slice(0, 100)}`);
    // The panel's reader says a moment after the editor is up what it reads; the command is there from then on.
    await until("Recognize Text offered", 60_000, async () => ((await ask()).isError ? undefined : true));
    const from = Date.now();
    await until("the dialog's Recognize text", 20_000, async () => ((await tool(ctx, "CreativeRequest", { app: "pdf", method: "ui.dialog.confirm", params: { dialog: "top" } }, true)).isError ? undefined : true));
    await until("the words on the page", 180_000, async () => ((await dirtyDot(ctx, PDF)) ? true : undefined));
    out(`read took_ms=${Date.now() - from}`);
    // The words are text now: selected with the mouse from the heading to the last line, and highlighted.
    await tool(ctx, "CreativeExecute", { app: "pdf", command: "view.select_tool" });
    const page = await pagePlace(ctx);
    const mouse = (type: string, x: number, y: number, buttons: number) => ctx.cdp.send("Input.dispatchMouseEvent", { type, ...page.at(x, y), button: type === "mouseMoved" && buttons === 0 ? "none" : "left", buttons, clickCount: type === "mouseMoved" ? 0 : 1 }, page.session);
    const [start, end] = [scan.drag[0]!, scan.drag[1]!];
    await mouse("mouseMoved", start.x, start.y, 0);
    await sleep(200);
    await mouse("mousePressed", start.x, start.y, 1);
    for (let i = 1; i <= 10; i++) {
      await sleep(40);
      await mouse("mouseMoved", start.x + ((end.x - start.x) * i) / 10, start.y + ((end.y - start.y) * i) / 10, 1);
    }
    await sleep(200);
    await mouse("mouseReleased", end.x, end.y, 0);
    const after = (await canvasPlace(ctx))?.value;
    if (after !== page.canvas) fail(`the panel changed its place during the drag: ${page.canvas}, then ${after}`);
    // As a person does: once the selection is seen.
    await sleep(1_000);
    await tool(ctx, "CreativeExecute", { app: "pdf", command: "comment.highlight" });
    const saved = await tool(ctx, "CreativeSave", { app: "pdf" });
    if (!saved.text.startsWith("Saved")) fail(`CreativeSave: ${saved.text.slice(0, 200)}`);
    const text = await readsAsText(file);
    const quads = /\/QuadPoints\s*\[([^\]]*)\]/.exec(new TextDecoder("latin1").decode(bytesOf(file)))?.[1]?.trim().split(/\s+/).length ?? 0;
    out(`read after=${JSON.stringify(text.slice(0, 300))} highlighted_boxes=${quads / 8}`);
    // Tesseract, looking for English and German at once, takes the capital Ä for an A: that is its own reading, not MOSS's. The other three it has to find.
    const wanted = process.platform === "linux" ? ["Größere", "für Müller", ...words] : [heading, ...words];
    for (const line of wanted) if (!text.includes(line)) fail(`the saved file doesn't hold ${JSON.stringify(line)}; a PDF reader finds ${JSON.stringify(text.slice(0, 300))}`);
    // The words lie on their picture, also on this slanted page: a reader may give the places as if the page were straight, here 6 to 8 points off.
    const places = await wordsFrom(file), [first, last] = [places.find((p) => p.word.startsWith("Größere")), places.find((p) => p.word.startsWith("Seeds"))];
    out(`read places first=${first?.from.toFixed(1)} (drawn at ${scan.from.first.toFixed(1)}) last=${last?.from.toFixed(1)} (drawn at ${scan.from.last.toFixed(1)})`);
    if (first === undefined || last === undefined || Math.abs(first.from - scan.from.first) > 3 || Math.abs(last.from - scan.from.last) > 3) fail(`the recognized words don't lie on their picture: ${first?.word} at ${first?.from} and ${last?.word} at ${last?.from}, drawn at ${scan.from.first.toFixed(1)} and ${scan.from.last.toFixed(1)}`);
    if (quads < 16) fail("the recognized words could not be selected: the highlight covers no two lines");
    await open();
    return `creative ${osName()}: the computer read the scanned page, its words were selected and highlighted, and the saved file holds them: ${text.slice(0, 120)}`;
  })();
}

async function addBox(ctx: ExampleCtx, name: string): Promise<number> {
  const rect = { x: 20, y: 20, width: 60, height: 40 };
  let made = await tool(ctx, "CreativeExecute", { app: "design", command: "shape.rectangle", params: rect }, true);
  if (made.isError) {
    const frame = await tool(ctx, "CreativeExecute", { app: "design", command: "frame.create", params: { x: 0, y: 0, width: 300, height: 200 } });
    const parent = /"id":\s*(\d+)/.exec(frame.text)?.[1] ?? fail(`frame.create answered no id: ${frame.text.slice(0, 160)}`);
    made = await tool(ctx, "CreativeExecute", { app: "design", command: "shape.rectangle", params: { ...rect, parent: Number(parent) } });
  }
  const id = /"id":\s*(\d+)/.exec(made.text)?.[1] ?? fail(`shape.rectangle answered no id: ${made.text.slice(0, 160)}`);
  await tool(ctx, "CreativeExecute", { app: "design", command: "node.set", params: { ids: [Number(id)], props: { name } } });
  return Number(id);
}

/** Row 8: Design: get the editor, open a .json, Save as .figcraft, add a shape, save in place, open again. */
export async function creativeDesignStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("design", async () => {
    const folder = need();
    const ms = await editorUp(ctx, DESIGN);
    const json = await tool(ctx, "CreativeOpen", { path: await treePath(ctx, DESIGN_JSON), app: "design", discard: true });
    if (!json.text.startsWith("Opened")) fail(`CreativeOpen ${DESIGN_JSON}: ${json.text.slice(0, 200)}`);
    await named(ctx, DESIGN, DESIGN_JSON);
    // A REST .json opens read-only: a save to its own path is refused with the plugin's sentence and the file is byte-identical.
    const jsonBefore = bytesOf(join(folder, DESIGN_JSON));
    const jsonSave = await tool(ctx, "CreativeSave", { app: "design", path: await treePath(ctx, DESIGN_JSON) }, true);
    out(`json_save_refused=${jsonSave.isError} exact=${jsonSave.text === JSON_SENTENCE}`);
    if (!jsonSave.isError || jsonSave.text !== JSON_SENTENCE) fail(`a save of the opened .json: expected the refusal ${JSON.stringify(JSON_SENTENCE)}, got ${JSON.stringify(jsonSave.text.slice(0, 200))}`);
    if (!same(jsonBefore, bytesOf(join(folder, DESIGN_JSON)))) fail(`${DESIGN_JSON} on disk changed though its save was refused`);
    const at = join(folder, DESIGN_FIGCRAFT);
    const first = await tool(ctx, "CreativeSave", { app: "design", path: await treePath(ctx, DESIGN_FIGCRAFT) });
    if (!first.text.startsWith("Saved")) fail(`Save as .figcraft: ${first.text.slice(0, 200)}`);
    const head = (b: Uint8Array) => new TextDecoder("latin1").decode(b.subarray(0, 2));
    const made = bytesOf(at);
    out(`figcraft_made bytes=${made.length} starts=${JSON.stringify(head(made))} sha=${sha(made)}`);
    if (head(made) !== "PK") fail("the .figcraft Save as isn't a ZIP archive");
    await named(ctx, DESIGN, DESIGN_FIGCRAFT);
    await addBox(ctx, "Added box");
    await until("the unsaved dot after the edit", 30_000, async () => ((await dirtyDot(ctx, DESIGN)) ? true : undefined));
    out("dirty_after_edit=true");
    const live = await tool(ctx, "CreativeInspect", { app: "design", params: { outline: true, allPages: true } });
    out(`layer_names_before_save=${[...live.text.matchAll(/"name":\s*"([^"]*)"/g)].map((m) => m[1]).join(" | ").slice(0, 300)}`);
    // The last edit named the shape. Read the actual outline after each press, including the restored name before saving.
    const hasBox = (text: string) => /"name":\s*"Added box"/.test(text);
    if (!hasBox(live.text)) fail("the added shape was missing before Undo");
    for (const action of ["undo", "redo"]) {
      await pressInLayer(ctx, `Design ${action}`, `${DESIGN.root} [data-creative-command="${action}"]:enabled`);
      await until(`the shape's name ${action === "undo" ? "removed" : "restored"} by Design ${action}`, 30_000, async () => {
        const outline = await tool(ctx, "CreativeInspect", { app: "design", params: { outline: true, allPages: true } });
        return /"name":/.test(outline.text) && hasBox(outline.text) === (action === "redo") ? true : undefined;
      });
      out(`design_${action} added_box_name=${action === "redo"}`);
    }
    const saved = await tool(ctx, "CreativeSave", { app: "design" });
    if (!saved.text.startsWith("Saved")) fail(`CreativeSave: ${saved.text.slice(0, 200)}`);
    const after = bytesOf(at);
    out(`figcraft_saved bytes=${after.length} starts=${JSON.stringify(head(after))} sha=${sha(after)} changed=${!same(made, after)}`);
    if (head(after) !== "PK") fail("the saved .figcraft isn't a ZIP archive");
    if (same(made, after)) fail("the .figcraft on disk didn't change after the edit and the save");
    await until("the unsaved dot gone after the save", 30_000, async () => ((await dirtyDot(ctx, DESIGN)) ? undefined : true));
    out("dirty_after_save=false");
    const again = await tool(ctx, "CreativeOpen", { path: await treePath(ctx, DESIGN_FIGCRAFT), app: "design", discard: true });
    if (!again.text.startsWith("Opened")) fail(`CreativeOpen of the saved .figcraft: ${again.text.slice(0, 200)}`);
    await named(ctx, DESIGN, DESIGN_FIGCRAFT);
    // The layers' names, as the editor's own outline gives them (the full inspect is long; the tool's text is whole, the log's line cut).
    const inspected = await tool(ctx, "CreativeInspect", { app: "design", params: { outline: true, allPages: true } });
    const names = [...inspected.text.matchAll(/"name":\s*"([^"]*)"/g)].map((m) => m[1]);
    const holds = names.includes("Added box");
    out(`reopened_layer_names=${names.join(" | ").slice(0, 400)} holds_shape=${holds}`);
    if (!holds) fail(`the re-opened .figcraft doesn't hold the added shape (its layers: ${names.join(", ").slice(0, 300)}; the inspect starts ${inspected.text.replace(/\s+/g, " ").slice(0, 200)})`);
    return `creative ${osName()}: the Design panel's bundled editor started (ready in ${ms} ms); ${DESIGN_JSON} opened, refused a save in place (byte-identical), saved as ${DESIGN_FIGCRAFT} (a ZIP), a shape added, its name undone and redone, then saved in place (${sha(made)} → ${sha(after)}), no unsaved dot after, and the re-opened file holds the shape`;
  })();
}

/** Row 9: a .fig in Design is never saved in place; its Save as .figcraft is written. */
export async function creativeDesignFigStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("design-fig", async () => {
    const folder = need();
    await editorUp(ctx, DESIGN);
    const open = await tool(ctx, "CreativeOpen", { path: await treePath(ctx, DESIGN_FIGCRAFT), app: "design", discard: true });
    if (!open.text.startsWith("Opened")) fail(`CreativeOpen ${DESIGN_FIGCRAFT}: ${open.text.slice(0, 200)}`);
    await named(ctx, DESIGN, DESIGN_FIGCRAFT);
    // A .fig the editor itself exports, under another name (the bot's save to a .fig path).
    const exported = await tool(ctx, "CreativeSave", { app: "design", path: await treePath(ctx, DESIGN_FIG) });
    if (!exported.text.startsWith("Saved")) fail(`the .fig export: ${exported.text.slice(0, 200)}`);
    const file = join(folder, DESIGN_FIG);
    const before = bytesOf(file);
    out(`fig_exported bytes=${before.length} sha=${sha(before)} starts=${JSON.stringify(new TextDecoder("latin1").decode(before.subarray(0, 2)))}`);
    const opened = await tool(ctx, "CreativeOpen", { path: await treePath(ctx, DESIGN_FIG), app: "design", discard: true });
    if (!opened.text.startsWith("Opened")) fail(`CreativeOpen ${DESIGN_FIG}: ${opened.text.slice(0, 200)}`);
    if (!opened.text.includes(`A ${FIG_SENTENCE.slice(2)}.`)) fail(`the open answer doesn't say the .fig is a copy: ${opened.text.slice(0, 240)}`);
    await named(ctx, DESIGN, DESIGN_FIG);
    await addBox(ctx, "Fig box");
    const refusals: string[] = [];
    for (const input of [{ app: "design", path: await treePath(ctx, DESIGN_FIG) }, { app: "design" }]) {
      const r = await tool(ctx, "CreativeSave", input, true);
      out(`fig_save_refused=${r.isError} exact=${r.text === FIG_SENTENCE} input=${JSON.stringify(input).slice(0, 80)}`);
      if (!r.isError) fail(`CreativeSave ${JSON.stringify(input)} wasn't refused for a .fig`);
      if (r.text !== FIG_SENTENCE) fail(`the refusal is ${JSON.stringify(r.text)}, not ${JSON.stringify(FIG_SENTENCE)}`);
      refusals.push("refused");
    }
    if (!same(before, bytesOf(file))) fail(`${DESIGN_FIG} on disk changed though its save was refused`);
    const copy = await tool(ctx, "CreativeSave", { app: "design", path: await treePath(ctx, DESIGN_COPY_FIGCRAFT) });
    if (!copy.text.startsWith("Saved")) fail(`Save as .figcraft: ${copy.text.slice(0, 200)}`);
    const written = bytesOf(join(folder, DESIGN_COPY_FIGCRAFT));
    out(`figcraft_beside bytes=${written.length} starts=${JSON.stringify(new TextDecoder("latin1").decode(written.subarray(0, 2)))}`);
    if (new TextDecoder("latin1").decode(written.subarray(0, 2)) !== "PK") fail("the Save as .figcraft isn't a ZIP archive");
    if (!same(before, bytesOf(file))) fail(`${DESIGN_FIG} on disk changed after the Save as`);
    return `creative ${osName()}: ${DESIGN_FIG} opened in Design as a copy: CreativeSave to its own path and with none were refused with the exact sentence, the file stayed byte-identical (${sha(before)}), and Save as ${DESIGN_COPY_FIGCRAFT} was written`;
  })();
}

/** Row 10: Files offers "Open in Design" for a .fig and pressing it opens the file in the Design panel. */
export async function creativeDesignOpenStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("design-open", async () => {
    need();
    await editorUp(ctx, DESIGN);
    await selectInFiles(ctx, DESIGN_FIG);
    // A way in from `file.open` (never a preview of the plugin's: only the PDF has one).
    const way = await until("the Files panel's way in for the .fig", 30_000, async () => ((await inLayerHas(ctx, "[data-creative-open][data-creative-preview=figcraft]")) ? true : undefined), () => dumpFrames(ctx.cdp));
    out(`fig_way_in_offered=${way}`);
    const preview = (await inLayer<boolean>(ctx, "!!document.querySelector('[data-creative-preview]:not([data-creative-open])')")) !== undefined;
    out(`fig_preview_from_creative=${preview}`);
    if (preview) fail("the plugin offers a preview for a .fig (only the PDF has one)");
    // ...and the stock preview region is what shows for it, drawn by the app.
    const stock = await inTreeHas(ctx, ".cl-files__preview");
    out(`fig_stock_preview_shown=${stock}`);
    if (!stock) fail("the Files panel shows no preview region for the .fig");
    await pressInLayer(ctx, "the Files panel's Open in Design for the .fig", "[data-creative-open][data-creative-preview=figcraft] button", "Open in Design", 30_000);
    out("fig_open_with=Open in Design pressed");
    await named(ctx, DESIGN, DESIGN_FIG);
    const said = await tool(ctx, "CreativeStatus", {});
    out(`status_names_fig=${said.text.includes(DESIGN_FIG)}`);
    if (!said.text.includes(DESIGN_FIG)) fail(`CreativeStatus doesn't name ${DESIGN_FIG} as open in Design`);
    const refused = await tool(ctx, "CreativeSave", { app: "design" }, true);
    if (!refused.isError || refused.text !== FIG_SENTENCE) fail(`a save of the .fig opened from Files isn't the exact sentence: ${refused.text.slice(0, 200)}`);
    return `creative ${osName()}: the Files panel offered "Open in Design" for ${DESIGN_FIG} (a way in, no preview of the plugin's); pressing it opened the file in the Design panel, which saves it only as a copy (the exact sentence)`;
  })();
}

/** Row 11: the person's Cmd+S / Ctrl+S in the editor: the managed save writes the open .figcraft. */
export async function creativeDesignKeyStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("design-key", async () => {
    const folder = need();
    await editorUp(ctx, DESIGN);
    const open = await tool(ctx, "CreativeOpen", { path: await treePath(ctx, DESIGN_FIGCRAFT), app: "design", discard: true });
    if (!open.text.startsWith("Opened")) fail(`CreativeOpen ${DESIGN_FIGCRAFT}: ${open.text.slice(0, 200)}`);
    await named(ctx, DESIGN, DESIGN_FIGCRAFT);
    const file = join(folder, DESIGN_FIGCRAFT);
    const before = bytesOf(file);
    await addBox(ctx, "Keyed box");
    await until("the unsaved dot after the edit", 30_000, async () => ((await dirtyDot(ctx, DESIGN)) ? true : undefined));
    // The page's own view of the key press, and the focus: a real press on the canvas first.
    const at = await until("the editor's canvas", 20_000, async () => {
      for (const d of await layerDocs(ctx.cdp, PLUGIN_ID)) {
        const c = await ctx.cdp.centerOf(d.session, "#figcraft_canvas").catch(() => undefined);
        if (c !== undefined) return { session: d.session, c };
      }
      return undefined;
    });
    // What the page sees: the key events, and every message the editor sends its host (a managed save, a failure, the unsaved state).
    await ctx.cdp.evaluate(at.session, `(() => {
      window.__keys = []; window.__fig = [];
      document.addEventListener('keydown', (e) => window.__keys.push(e.key + '/' + e.code + '/meta=' + e.metaKey + '/ctrl=' + e.ctrlKey), true);
      for (const t of ['save', 'failed', 'dirty']) window.addEventListener('figcraft:' + t, (e) => { const d = e.detail || {}; window.__fig.push('figcraft:' + t + ' id=' + d.id + ' name=' + d.name + ' saveAs=' + d.saveAs + ' dirty=' + d.dirty + ' bytes=' + (d.bytes ? (d.bytes.byteLength ?? d.bytes.length) : '-') + ' error=' + d.error); }, true);
      return true;
    })()`);
    out(`open_route=${(await ctx.cdp.evaluate(at.session, "(document.getElementById('figcraft_canvas') || document.createElement('i')).getAttribute('data-open-route') || 'none'").catch(() => "unreadable"))}`);
    const key = await pressSaveKey(ctx, PLUGIN_ID, "#figcraft_canvas");
    const seen = await ctx.cdp.evaluate(at.session, "(window.__keys || []).join(' | ')").catch(() => "unreadable");
    out(`key_pressed=${key} keys_seen_by_the_page=${String(seen).slice(0, 200)}`);
    await sleep(3000);
    const events = await ctx.cdp.evaluate(at.session, "(window.__fig || []).join(' | ')").catch(() => "unreadable");
    out(`editor_events_after_key=${String(events).slice(0, 500)}`);
    const changed = await until("the .figcraft on disk to change after the key press", 40_000, async () => (same(before, bytesOf(file)) ? undefined : true)).then(() => true, () => false);
    const note = (await inLayer<string>(ctx, `(document.querySelector('${DESIGN.root} [data-creative-note]') || {}).textContent || ''`))?.value ?? "";
    out(`after_key changed=${changed} note=${note} sha_before=${sha(before)} sha_after=${sha(bytesOf(file))}`);
    if (!changed) fail(`${key} didn't save: the file on disk is unchanged (the page saw: ${String(seen).slice(0, 160) || "no key"}; the panel's note: ${note || "none"})`);
    await until("the unsaved dot gone after the managed save", 45_000, async () => ((await dirtyDot(ctx, DESIGN)) ? undefined : true));
    out("dirty_after_key_save=false");
    const head = new TextDecoder("latin1").decode(bytesOf(file).subarray(0, 2));
    if (head !== "PK") fail("the file the key press saved isn't a ZIP archive");
    // With Shift it asks for the place, though the document has a name: the picker cancelled writes nothing, a place picked is written.
    await addBox(ctx, "Shifted box");
    await until("the unsaved dot after the second edit", 30_000, async () => ((await dirtyDot(ctx, DESIGN)) ? true : undefined));
    const kept = bytesOf(file);
    const answers = join(ctx.root, UNIT_FILE_PICKS);
    writeFileSync(answers, "");
    const shifted = await pressSaveKey(ctx, PLUGIN_ID, "#figcraft_canvas", true);
    await sleep(5000);
    if (!same(kept, bytesOf(file))) fail(`${shifted} wrote over ${DESIGN_FIGCRAFT} without asking for a place`);
    if (!(await dirtyDot(ctx, DESIGN))) fail(`${shifted} was cancelled, and the document reads as saved`);
    const as = join(folder, "Design-key-as.figcraft");
    writeFileSync(answers, `save=${as}\n`);
    try {
      await pressSaveKey(ctx, PLUGIN_ID, "#figcraft_canvas", true);
      await until("the .figcraft at the place picked", 60_000, async () => (existsSync(as) && bytesOf(as).length > 4 ? true : undefined));
    } finally {
      writeFileSync(answers, "");
    }
    await until("the unsaved dot gone after the Save as", 45_000, async () => ((await dirtyDot(ctx, DESIGN)) ? undefined : true));
    if (!same(kept, bytesOf(file))) fail(`${shifted} changed ${DESIGN_FIGCRAFT}, which it was to leave as it was`);
    out(`shift_save_as asked=true written=${sha(bytesOf(as))} original=${sha(kept)}`);
    return `creative ${osName()}: ${key} pressed as a real key in the Design editor (the page saw ${String(seen).slice(0, 80)}): the managed save wrote ${DESIGN_FIGCRAFT} through MOSS (${sha(before)} → ${sha(bytesOf(file))}) and the panel shows no unsaved dot; ${shifted} asked for a place each time (cancelled, it wrote nothing) and left the first file as it was`;
  })();
}

/** Row 12: Design: B over an edited A is refused, then opens with discard. */
export async function creativeDesignDiscardStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("design-discard", async () => {
    need();
    await editorUp(ctx, DESIGN);
    const open = async (name: string, discard?: boolean) => tool(ctx, "CreativeOpen", { path: await treePath(ctx, name), app: "design", ...(discard ? { discard: true } : {}) }, true);
    const first = await open(DESIGN_FIGCRAFT, true);
    if (first.isError) fail(`CreativeOpen ${DESIGN_FIGCRAFT}: ${first.text.slice(0, 200)}`);
    await named(ctx, DESIGN, DESIGN_FIGCRAFT);
    await addBox(ctx, "Unsaved box");
    await until("the unsaved dot", 30_000, async () => ((await dirtyDot(ctx, DESIGN)) ? true : undefined));
    const refused = await open(DESIGN_COPY_FIGCRAFT);
    const want = `${DESIGN_FIGCRAFT} has unsaved changes. Save it first, or pass discard: true`;
    out(`design refused=${refused.isError} text=${refused.text.slice(0, 200)}`);
    if (!refused.isError || refused.text !== want) fail(`opening ${DESIGN_COPY_FIGCRAFT} over the edited ${DESIGN_FIGCRAFT}: expected ${JSON.stringify(want)}, got ${JSON.stringify(refused.text.slice(0, 200))}`);
    if ((await nameIn(ctx, DESIGN)) !== DESIGN_FIGCRAFT) fail(`the panel's name moved to ${await nameIn(ctx, DESIGN)} though the open was refused`);
    const done = await open(DESIGN_COPY_FIGCRAFT, true);
    if (done.isError || !done.text.startsWith("Opened")) fail(`CreativeOpen ${DESIGN_COPY_FIGCRAFT} with discard: ${done.text.slice(0, 200)}`);
    await named(ctx, DESIGN, DESIGN_COPY_FIGCRAFT);
    return `creative ${osName()}: Design: ${DESIGN_COPY_FIGCRAFT} over the edited ${DESIGN_FIGCRAFT} refused with the unsaved words, then opened with discard`;
  })();
}


// ---- the Photo tools: PhotoCraft's command-line program, with no panel (plugins/creative/host/photo.ts) ----

const crcTable = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (b: Uint8Array): number => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

/** A true RGB PNG of one colour, `w` x `h`. */
export function solidPng(w: number, h: number, rgb: [number, number, number]): Uint8Array {
  return paintedPng(w, h, () => rgb);
}

/** A true RGB PNG, `w` x `h`, whose pixel at (x, y) is `pixel(x, y)`. */
export function paintedPng(w: number, h: number, pixel: (x: number, y: number) => readonly [number, number, number]): Uint8Array {
  const raw = new Uint8Array((1 + w * 3) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set(pixel(x, y), y * (1 + w * 3) + 1 + x * 3);
  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + data.length);
    const v = new DataView(out.buffer);
    v.setUint32(0, data.length);
    out.set(new TextEncoder().encode(type), 4);
    out.set(data, 8);
    v.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
  };
  const ihdr = new Uint8Array(13);
  const iv = new DataView(ihdr.buffer);
  iv.setUint32(0, w); iv.setUint32(4, h); ihdr[8] = 8; ihdr[9] = 2;
  const parts = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", new Uint8Array(deflateSync(raw))), chunk("IEND", new Uint8Array(0))];
  const outBytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { outBytes.set(p, at); at += p.length; }
  return outBytes;
}

/** Every process on this computer by name: no PhotoCraft application may run (the program is `photocraft-cli`). */
function photoProcesses(): string[] {
  const r = process.platform === "win32" ? spawnSync("tasklist", ["/FO", "CSV", "/NH"], { encoding: "utf8" }) : spawnSync("ps", ["-A", "-o", "comm="], { encoding: "utf8" });
  const lines = (r.stdout ?? "").split("\n").map((l) => l.trim()).filter((l) => l !== "");
  const names = process.platform === "win32" ? lines.map((l) => l.split('","')[0]!.replace(/^"/, "")) : lines.map((l) => l.slice(l.lastIndexOf("/") + 1));
  return names.filter((n) => /^photocraft(\.exe)?$/i.test(n));
}

const photoPlaced = (ctx: ExampleCtx): boolean => existsSync(downloadNameFolder(ctx.home, PLUGIN_ID, `photocraft-cli-${thisPlatform()}`));
const PHOTO_PNG = "Photo-source.png";
const PHOTO_RGB: [number, number, number] = [200, 40, 10];

/** One large file's way: opened, changed, saved to `to` (none: in place), whole on disk, opened again. Every time is printed. */
async function largeFile(ctx: ExampleCtx, p: PanelSel, app: string, file: string, to: string | undefined, edit: () => Promise<unknown>): Promise<{ after: Uint8Array; said: string }> {
  const folder = need(), before = bytesOf(join(folder, file)), target = to ?? file;
  if (before.length < LARGE_FILE) fail(`${file} is only ${before.length} bytes`);
  const timed = async (name: string, input: Record<string, unknown>, starts: string): Promise<number> => {
    const t = Date.now(), r = await tool(ctx, name, input);
    if (!r.text.startsWith(starts)) fail(`${name} ${target}: ${r.text.slice(0, 200)}`);
    return Date.now() - t;
  };
  await editorUp(ctx, p);
  const opened = await timed("CreativeOpen", { path: await treePath(ctx, file), app, discard: true }, "Opened");
  await named(ctx, p, file);
  await edit();
  await until("the unsaved dot after the edit", 60_000, async () => ((await dirtyDot(ctx, p)) ? true : undefined));
  const saved = await timed("CreativeSave", { app, ...(to === undefined ? {} : { path: await treePath(ctx, to) }) }, "Saved");
  await until("the unsaved dot gone after the save", 60_000, async () => ((await dirtyDot(ctx, p)) ? undefined : true));
  const after = bytesOf(join(folder, target));
  if (after.length < LARGE_FILE) fail(`${target} is ${after.length} bytes after the save, less than what it holds`);
  if (to === undefined ? same(before, after) : !same(before, bytesOf(join(folder, file)))) fail(to === undefined ? `${file} on disk didn't change` : `${file} on disk changed`);
  const again = await timed("CreativeOpen", { path: await treePath(ctx, target), app, discard: true }, "Opened");
  await named(ctx, p, target);
  const mb = (n: number) => (n / 1024 / 1024).toFixed(1);
  const said = `${file} (${mb(before.length)} MB) opened in ${opened} ms, saved${to === undefined ? "" : ` as ${to}`} (${mb(after.length)} MB) in ${saved} ms, opened again in ${again} ms`;
  out(`large ${said}`);
  return { after, said };
}

const putLarge = (name: string, make: () => Uint8Array): void => { const at = join(need(), name); if (!existsSync(at)) writeFileSync(at, make()); };

/** A large .pdf, saved in place. */
export async function creativeLargePdfStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("large pdf", async () => {
    putLarge("Large.pdf", largePdf);
    const { after, said } = await largeFile(ctx, PDF, "pdf", "Large.pdf", undefined, () => editPdf(ctx));
    // Another program's save to it meanwhile is not undone unasked: the panel writes a file of this size itself.
    const path = await treePath(ctx, "Large.pdf"), other = largePdf();
    await editPdf(ctx);
    writeFileSync(join(need(), "Large.pdf"), other);
    const refused = await tool(ctx, "CreativeSave", { app: "pdf" }, true);
    if (!refused.isError || !refused.text.includes("Large.pdf was changed on disk by something other than Creative") || !same(other, bytesOf(join(need(), "Large.pdf")))) fail(`a save over a changed Large.pdf: ${refused.text.slice(0, 240)}`);
    const wanted = await tool(ctx, "CreativeSave", { app: "pdf", path, replace: true });
    if (!wanted.text.startsWith("Saved") || same(other, bytesOf(join(need(), "Large.pdf")))) fail(`a save with replace: true: ${wanted.text.slice(0, 200)}`);
    if (new TextDecoder().decode(after.subarray(0, 5)) !== "%PDF-" || !new TextDecoder("latin1").decode(after.subarray(-64)).includes("%%EOF")) fail("the saved file isn't a whole PDF");
    return `creative ${osName()}: ${said}; changed by another program meanwhile, the next save was refused and the file left as it was, and written with replace: true`;
  })();
}

/** A large .svg, saved beside it. */
export async function creativeLargeVectorStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("large vector", async () => {
    putLarge("Large.svg", largeSvg);
    const { after, said } = await largeFile(ctx, VECTOR, "vector", "Large.svg", "Large-out.svg", () => tool(ctx, "CreativeExecute", { app: "vector", command: "shape.rectangle", params: { x: 20, y: 70, width: 40, height: 40 } }));
    const text = new TextDecoder().decode(after), shapes = shapeCount(text);
    if (!text.trimEnd().endsWith("</svg>") || shapes < 2) fail(`the saved .svg isn't whole, or the added shape is missing (${shapes} shapes)`);
    return `creative ${osName()}: ${said}; it holds ${shapes} shapes`;
  })();
}

/** A large design: a picture of about 9 MB put into a shape as a person's paste is, saved as a .figcraft, then that file changed and saved in place. */
export async function creativeLargeDesignStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("large design", async () => {
    await editorUp(ctx, DESIGN);
    await tool(ctx, "CreativeOpen", { path: await treePath(ctx, DESIGN_JSON), app: "design", discard: true });
    await named(ctx, DESIGN, DESIGN_JSON);
    const id = await addBox(ctx, "First box");
    const put = await inLayer<string>(ctx, `(async () => {
      if (window.figcraft === undefined) return "";
      const w = 1800, h = 1700, c = new OffscreenCanvas(w, h), g = c.getContext("2d"), px = g.createImageData(w, h);
      for (let i = 0, x = 0x2545f491; i < px.data.length; i++) { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; px.data[i] = i % 4 === 3 ? 255 : x & 255; }
      g.putImageData(px, 0, 0);
      const url = await new Promise(async (done) => { const r = new FileReader(); r.onload = () => done(r.result); r.readAsDataURL(await c.convertToBlob({ type: "image/png" })); });
      const said = await window.figcraft.execute("image.replace", { ids: [${id}], index: 0, data: url.slice(url.indexOf(",") + 1) });
      return "put " + url.length + " " + JSON.stringify(said ?? null).slice(0, 200);
    })().catch((e) => "failed " + e)`);
    out(`large design ${put?.value}`);
    if (put?.value.startsWith("put ") !== true) fail(`the picture wasn't put in the shape: ${put?.value}`);
    const t = Date.now(), first = await tool(ctx, "CreativeSave", { app: "design", path: await treePath(ctx, "Large.figcraft") }), ms = Date.now() - t;
    if (!first.text.startsWith("Saved")) fail(`CreativeSave Large.figcraft: ${first.text.slice(0, 200)}`);
    const { after, said } = await largeFile(ctx, DESIGN, "design", "Large.figcraft", undefined, () => addBox(ctx, "Second box"));
    if (new TextDecoder("latin1").decode(after.subarray(0, 2)) !== "PK") fail("the saved .figcraft isn't a ZIP archive");
    const outline = await tool(ctx, "CreativeInspect", { app: "design", params: { outline: true } });
    for (const name of ["First box", "Second box"]) if (!outline.text.includes(`"${name}"`)) fail(`${name} is missing after opening again: ${outline.text.slice(0, 200)}`);
    return `creative ${osName()}: saved as Large.figcraft in ${ms} ms; ${said}; both added shapes are in it`;
  })();
}

/** Row 205: read-only tools never ask; the first PhotoOpen asks and a no downloads nothing. */
export async function creativePhotoAskStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("photo-ask", async () => {
    const folder = need();
    const file = join(folder, PHOTO_PNG);
    writeFileSync(file, solidPng(16, 12, PHOTO_RGB));
    const path = await treePath(ctx, PHOTO_PNG);
    if (photoPlaced(ctx)) fail("PhotoCraft's command-line program is already placed: the first use can't be asked");
    const session = run.session ?? fail("no coding session");
    for (const [name, input] of [["PhotoStatus", {}], ["PhotoCommands", {}], ["PhotoInspect", { path }]] as const) {
      const r = await callTurn(ctx, session, name, input);
      out(`${name} isError=${r.result.isError} cards=${JSON.stringify(r.cards).slice(0, 200)} text=${r.result.text.slice(0, 200)}`);
      if (r.cards.some((c) => /confirm card/.test(c))) fail(`${name} raised the plugin's confirm card: a read-only call never asks`);
      if (name !== "PhotoStatus" && !/isn't downloaded yet/.test(r.result.text)) fail(`${name} didn't say the program isn't downloaded yet: ${r.result.text.slice(0, 200)}`);
    }
    if (photoPlaced(ctx)) fail("a read-only call downloaded the program");
    const no = await callTurn(ctx, session, "PhotoOpen", { path }, { deny: true });
    out(`no isError=${no.result.isError} cards=${JSON.stringify(no.cards).slice(0, 300)} text=${no.result.text.slice(0, 300)}`);
    if (!no.cards.some((c) => /confirm card, denied/.test(c))) fail(`no confirm card was asked and denied (cards: ${no.cards.join("; ").slice(0, 300)})`);
    if (!no.result.isError || !/you said no to PhotoCraft's command-line program\. Nothing was downloaded/.test(no.result.text)) fail(`the bot wasn't told plainly: ${no.result.text.slice(0, 240)}`);
    if (photoPlaced(ctx)) fail("PhotoCraft's command-line program was downloaded after a no");
    return `creative ${osName()}: PhotoStatus, PhotoCommands and PhotoInspect raised no card and the last two said the program isn't downloaded yet; PhotoOpen raised the confirm card (${no.cards.find((c) => /confirm/.test(c))?.slice(0, 80)}); answered no, the bot was told "${no.result.text.slice(0, 90)}" and nothing was downloaded`;
  })();
}

/** Row 206: yes; the program edits the PNG on disk. */
export async function creativePhotoInvertStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("photo-invert", async () => {
    const folder = need();
    const file = join(folder, PHOTO_PNG);
    if (!existsSync(file)) fail(`needs the row before (${PHOTO_PNG} isn't there)`);
    const before = bytesOf(file);
    const path = await treePath(ctx, PHOTO_PNG);
    const session = run.session ?? fail("no coding session");
    const opened = await callTurn(ctx, session, "PhotoOpen", { path });
    out(`open isError=${opened.result.isError} cards=${JSON.stringify(opened.cards).slice(0, 300)} text=${opened.result.text.slice(0, 260)}`);
    if (opened.result.isError || !opened.result.text.startsWith("Opened")) fail(`PhotoOpen: ${opened.result.text.slice(0, 240)}`);
    if (!opened.cards.some((c) => /confirm card/.test(c))) fail(`the first use raised no confirm card (cards: ${opened.cards.join("; ").slice(0, 300)})`);
    if (!photoPlaced(ctx)) fail("the card was answered yes but PhotoCraft's command-line program isn't placed");
    const program = /\(([^;)]*cli[^;)]*);/.exec(opened.result.text)?.[1] ?? "(not named)";
    out(`program=${program}`);
    await tool(ctx, "PhotoExecute", { command: "image.adjustments.invert" });
    const saved = await tool(ctx, "PhotoSave", {});
    if (!saved.text.startsWith("Saved Photo-source.psd")) fail(`PhotoSave: ${saved.text.slice(0, 200)}`);
    if (!same(bytesOf(file), before)) fail("the PNG that was opened changed on disk");
    const over = await tool(ctx, "PhotoSave", { path, replace: true }, true);
    if (!over.isError || !over.text.includes("is the picture that was opened, and it stays as it is") || !same(bytesOf(file), before)) fail(`a save over the PNG that was opened: ${over.text.slice(0, 200)}`);
    const layers = new TextDecoder("latin1").decode(bytesOf(join(folder, "Photo-source.psd")).subarray(0, 4));
    if (layers !== "8BPS") fail(`the file beside it isn't a .psd (it starts ${JSON.stringify(layers)})`);
    await tool(ctx, "PhotoSave", { path: await treePath(ctx, "Photo-inverted.png") });
    const after = bytesOf(join(folder, "Photo-inverted.png"));
    const head = Array.from(after.subarray(0, 4));
    if (head.join(",") !== "137,80,78,71") fail(`the saved file isn't a PNG (it starts ${head.join(",")})`);
    const img = readPng(Buffer.from(after));
    const px = img.rows[0]!.subarray(0, 3);
    const want = PHOTO_RGB.map((c) => 255 - c);
    out(`pixel0=${Array.from(px).join(",")} want=${want.join(",")} size=${img.width}x${img.height}`);
    if (img.width !== 16 || img.height !== 12) fail(`the picture is ${img.width}x${img.height}, not 16x12`);
    for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
      const p = img.rows[y]!.subarray(x * img.bpp, x * img.bpp + 3);
      if (Math.abs(p[0]! - want[0]!) > 1 || Math.abs(p[1]! - want[1]!) > 1 || Math.abs(p[2]! - want[2]!) > 1) fail(`pixel ${x},${y} is ${Array.from(p).join(",")}, not the inverse ${want.join(",")}`);
    }
    const apps = photoProcesses();
    out(`photocraft_processes=${apps.join(",") || "none"}`);
    if (apps.length > 0) fail(`a PhotoCraft application is running: ${apps.join(", ")}`);
    return `creative ${osName()}: the confirm card answered yes, the engine placed PhotoCraft's command-line program (${program}); PhotoExecute image.adjustments.invert and PhotoSave wrote Photo-source.psd and left ${PHOTO_PNG} as it was; its copy as a PNG has every pixel the inverse of (${PHOTO_RGB.join(",")}), (${want.join(",")}); no PhotoCraft application was running`;
  })();
}

/** Row 207: convert PNG to JPG. */
export async function creativePhotoConvertStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("photo-convert", async () => {
    const folder = need();
    const png = join(folder, PHOTO_PNG);
    if (!existsSync(png)) fail(`needs the rows before (${PHOTO_PNG} isn't there)`);
    const before = bytesOf(png);
    const jpgPath = await treePath(ctx, "Photo-copy.jpg");
    const r = await tool(ctx, "PhotoSave", { path: jpgPath });
    if (!r.text.startsWith("Saved")) fail(`PhotoSave to a .jpg: ${r.text.slice(0, 200)}`);
    const jpg = bytesOf(join(folder, "Photo-copy.jpg"));
    const head = Array.from(jpg.subarray(0, 3)).map((b) => b.toString(16).padStart(2, "0")).join(" ");
    out(`jpg bytes=${jpg.length} starts=${head}`);
    if (head !== "ff d8 ff") fail(`the copy isn't a JPEG (it starts ${head})`);
    if (!same(bytesOf(png), before)) fail(`${PHOTO_PNG} on disk changed when the copy was made`);
    return `creative ${osName()}: PhotoSave with a path made Photo-copy.jpg by the program's convert (${jpg.length} bytes, starts ${head}), and ${PHOTO_PNG} on disk is unchanged`;
  })();
}

/** A .psd's layers as its own bytes say them, bottom to top: each one's name, and how much of the canvas it covers. */
export function psdLayers(b: Uint8Array): { name: string; width: number; height: number }[] {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (new TextDecoder("latin1").decode(b.subarray(0, 4)) !== "8BPS") fail("not a .psd");
  let at = 26;
  at += 4 + v.getUint32(at); // the colour mode's data
  at += 4 + v.getUint32(at); // the image resources
  if (v.getUint32(at) === 0 || v.getUint32(at + 4) === 0) return [];
  const count = Math.abs(v.getInt16(at + 8));
  at += 10;
  const out: { name: string; width: number; height: number }[] = [];
  for (let i = 0; i < count; i++) {
    const [top, left, bottom, right] = [v.getInt32(at), v.getInt32(at + 4), v.getInt32(at + 8), v.getInt32(at + 12)];
    at += 18 + 6 * v.getUint16(at + 16) + 12; // the channels, then the blend mode, opacity and flags
    const next = at + 4 + v.getUint32(at);
    let p = at + 4;
    p += 4 + v.getUint32(p); // the mask
    p += 4 + v.getUint32(p); // the blending ranges
    out.push({ name: new TextDecoder("latin1").decode(b.subarray(p + 1, p + 1 + b[p]!)), width: right! - left!, height: bottom! - top! });
    at = next;
  }
  return out;
}

/** Two commands, one on the other's layer: what the program keeps between them. */
export async function creativePhotoLayersStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("photo-layers", async () => {
    const folder = need(), at = (name: string) => join(folder, name);
    if (!photoPlaced(ctx)) fail("needs the rows before (PhotoCraft's command-line program isn't placed)");
    const base = solidPng(40, 30, PHOTO_RGB);
    writeFileSync(at("Layers.png"), base);
    const path = await treePath(ctx, "Layers.png");
    const made = await tool(ctx, "PhotoExecute", { command: "layer.new.layer", params: { name: "Ink" }, path });
    const id = /"layer":\s*(\d+)/.exec(made.text)?.[1] ?? fail(`layer.new.layer answered no layer: ${made.text.slice(0, 200)}`);
    await tool(ctx, "PhotoExecute", { command: "paint.stroke", params: { points: [[4, 15, 1], [30, 15, 1]], size: 6, hardness: 1, color: "#00ff00" } });
    const seen = await tool(ctx, "PhotoInspect", {});
    // The layer the first call made is there in a later one, and is the one it works on (the answer's first words: the test's model keeps no more).
    if (!new RegExp(`^In Layers\\.png \\(without the panel\\):\\s*\\{\\s*"activeLayer":\\s*${id},`).test(seen.text)) fail(`PhotoInspect after both commands doesn't have layer ${id} active: ${seen.text.slice(0, 240)}`);
    await tool(ctx, "PhotoSave", { path: await treePath(ctx, "Layers-flat.png") });
    const saved = await tool(ctx, "PhotoSave", {});
    if (!saved.text.startsWith("Saved Layers.psd")) fail(`PhotoSave: ${saved.text.slice(0, 200)}`);
    const layers = psdLayers(bytesOf(at("Layers.psd"))), said = layers.map((l) => `${l.name} ${l.width}x${l.height}`).join(", ");
    out(`layers_in_the_psd=${said}`);
    const ink = layers[1];
    if (layers.length !== 2 || ink?.name !== "Ink") fail(`Layers.psd holds ${layers.length} layer(s) (${said}), not the picture and Ink above it`);
    if (ink!.width < 20 || ink!.height < 4 || (ink!.width === 40 && ink!.height === 30)) fail(`the stroke isn't alone on the layer Ink (${said})`);
    const flat = readPng(Buffer.from(bytesOf(at("Layers-flat.png")))), rgb = (x: number, y: number) => Array.from(flat.rows[y]!.subarray(x * flat.bpp, x * flat.bpp + 3));
    out(`flat stroke=${rgb(16, 15).join(",")} beside=${rgb(20, 2).join(",")}`);
    const near = (a: number[], b: readonly number[]) => a.every((n, i) => Math.abs(n - b[i]!) <= 2);
    if (!near(rgb(16, 15), [0, 255, 0]) || !near(rgb(20, 2), PHOTO_RGB)) fail(`the flat export shows ${rgb(16, 15).join(",")} in the stroke and ${rgb(20, 2).join(",")} beside it`);
    if (!same(bytesOf(at("Layers.png")), base)) fail("the picture that was opened changed on disk");
    return `creative ${osName()}: layer.new.layer and then paint.stroke in two PhotoExecute calls on Layers.png: Layers.psd holds ${said}; the flat export has the stroke (${rgb(16, 15).join(",")}) on the picture's own colour (${rgb(20, 2).join(",")}); Layers.png is byte-identical`;
  })();
}

/** The layer a command names is the one it works on, though it isn't the top one. */
export async function creativePhotoLowerStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("photo-lower", async () => {
    const folder = need();
    if (!photoPlaced(ctx)) fail("needs the rows before (PhotoCraft's command-line program isn't placed)");
    writeFileSync(join(folder, "Lower.png"), solidPng(40, 30, PHOTO_RGB));
    const path = await treePath(ctx, "Lower.png");
    for (const name of ["Low", "High"]) await tool(ctx, "PhotoExecute", { command: "layer.new.layer", params: { name }, path });
    const stroke = { command: "paint.stroke", params: { points: [[4, 15, 1], [30, 15, 1]], size: 6, hardness: 1, color: "#00ff00" } };
    const none = await tool(ctx, "PhotoExecute", { ...stroke, layer: "Middle" }, true);
    if (!none.isError || !/Lower\.png has no layer "Middle", so nothing was changed\. Its layers, top first: \d+ "High", \d+ "Low", /.test(none.text)) fail(`a layer that isn't there answered: ${none.text.slice(0, 300)}`);
    const by = await tool(ctx, "PhotoExecute", { ...stroke, layer: "Low" });
    if (by.text.includes("layer.select") || !by.text.includes("paint.stroke")) fail(`the answer isn't the stroke's own: ${by.text.slice(0, 300)}`);
    const saved = await tool(ctx, "PhotoSave", {});
    if (!saved.text.startsWith("Saved Lower.psd")) fail(`PhotoSave: ${saved.text.slice(0, 200)}`);
    const layers = psdLayers(bytesOf(join(folder, "Lower.psd"))), said = layers.map((l) => `${l.name} ${l.width}x${l.height}`).join(", ");
    out(`lower layers_in_the_psd=${said}`);
    const [, low, high] = layers;
    if (layers.length !== 3 || low?.name !== "Low" || high?.name !== "High") fail(`Lower.psd holds ${said}, not the picture, Low and High`);
    if (low!.width < 20 || low!.height < 4 || (low!.width === 40 && low!.height === 30) || high!.width * high!.height !== 0) fail(`the stroke isn't on Low alone (${said})`);
    return `creative ${osName()}: paint.stroke with layer "Low" under an empty layer High: Lower.psd holds ${said}; layer "Middle" was refused with the names of the layers there are`;
  })();
}

/** Whose copy, which file: two sessions at once with the real program, then the Photo panel with unsaved work. */
export async function creativePhotoOwnStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("photo-own", async () => {
    const folder = need(), one = run.session ?? fail("no coding session");
    if (!photoPlaced(ctx)) fail("needs the rows before (PhotoCraft's command-line program isn't placed)");
    const red: [number, number, number] = [200, 40, 10], blue: [number, number, number] = [10, 60, 220];
    writeFileSync(join(folder, "Own-a.png"), solidPng(16, 12, red));
    writeFileSync(join(folder, "Own-b.png"), solidPng(16, 12, blue));
    const [a, b] = [await treePath(ctx, "Own-a.png"), await treePath(ctx, "Own-b.png")], at = (name: string) => a.replace("Own-a.png", name);
    const two = (await ctx.rpc.request<{ session: string }>("agent.start", { backend: "moss-code", computer: a.split("/")[1]!, root: a.slice(0, a.lastIndexOf("/")) }, 60_000)).session;
    const call = async (session: string, name: string, input: Record<string, unknown>, says: string, refused = false): Promise<string> => {
      const r = (await callTurn(ctx, session, name, input)).result, who = session === one ? "one" : "two";
      out(`own_picture ${who} ${name} ${JSON.stringify(input).slice(0, 160)} isError=${r.isError} text=${r.text.slice(0, 300)}`);
      if (r.isError !== refused || !r.text.includes(says)) fail(`session ${who}'s ${name} answered ${r.text.slice(0, 240)}; expected ${refused ? "a refusal" : "an answer"} with "${says}"`);
      return r.text;
    };
    /** The one colour of a picture on disk, as a PNG the program itself makes of it. */
    const colourOf = async (session: string, psd: string, copy: string): Promise<string> => {
      await call(session, "PhotoOpen", { path: at(psd) }, `Opened ${psd}`);
      await call(session, "PhotoSave", { path: at(copy) }, `Saved ${copy}`);
      return Array.from(readPng(Buffer.from(bytesOf(join(folder, copy)))).rows[0]!.subarray(0, 3)).join(",");
    };
    const inverse = (c: readonly number[]) => c.map((x) => 255 - x).join(",");
    const near = (x: string, y: string) => x.split(",").every((n, i) => Math.abs(Number(n) - Number(y.split(",")[i])) <= 1);
    const invert = { command: "image.adjustments.invert" };
    await call(one, "PhotoOpen", { path: a }, "Opened Own-a.png");
    await call(two, "PhotoOpen", { path: b }, "Opened Own-b.png");
    await call(one, "PhotoExecute", invert, "In Own-a.png (without the panel):");
    await call(two, "PhotoExecute", invert, "In Own-b.png (without the panel):");
    await call(one, "PhotoSave", {}, "Saved Own-a.psd");
    await call(two, "PhotoSave", {}, "Saved Own-b.psd");
    await call(one, "PhotoSave", { path: b }, "Own-b.png is already there and isn't the open picture. Pass replace: true", true);
    const [ca, cb] = [await colourOf(one, "Own-a.psd", "Own-a-out.png"), await colourOf(two, "Own-b.psd", "Own-b-out.png")];
    out(`own_picture on_disk a=${ca} b=${cb}`);
    if (!near(ca, inverse(red)) || !near(cb, inverse(blue))) fail(`after both saved, Own-a.psd is ${ca} and Own-b.psd ${cb}, not ${inverse(red)} and ${inverse(blue)}`);
    // Both on one .psd: the second save would undo the first.
    await call(one, "PhotoExecute", { ...invert, path: at("Own-a.psd") }, "In Own-a.psd (without the panel):");
    await call(two, "PhotoExecute", { ...invert, path: at("Own-a.psd") }, "In Own-a.psd (without the panel):");
    await call(two, "PhotoSave", { path: at("Own-a.psd") }, "Saved Own-a.psd");
    const theirs = bytesOf(join(folder, "Own-a.psd"));
    await call(one, "PhotoSave", { path: at("Own-a.psd") }, `Own-a.psd was saved by session ${two} after it was opened or last saved here`, true);
    if (!same(theirs, bytesOf(join(folder, "Own-a.psd")))) fail("a refused save changed Own-a.psd");
    // The first session's own panel, with a picture changed and not saved.
    await editorUp(ctx, PHOTO);
    await call(one, "CreativeOpen", { path: a, app: "photo" }, "Opened Own-a.png in Photo.");
    await call(one, "CreativeExecute", { app: "photo", ...invert }, "In Own-a.png (the Photo panel):");
    await until("the unsaved dot after the edit", 60_000, async () => ((await dirtyDot(ctx, PHOTO)) ? true : undefined));
    await call(two, "CreativeOpen", { path: b }, "Opened Own-b.png with PhotoCraft's command-line program");
    await call(two, "PhotoExecute", invert, "In Own-b.png (without the panel):");
    await call(two, "PhotoSave", { path: a, replace: true }, `Own-a.png is open in the Photo panel of session ${one}`, true);
    await call(two, "CreativeOpen", { path: b, show: true }, "Own-a.png has unsaved changes", true);
    if (!(await dirtyDot(ctx, PHOTO))) fail("the panel's unsaved work is gone after the refused open");
    await call(one, "CreativeSave", { app: "photo", path: at("Own-a-panel.psd") }, "Saved Own-a-panel.psd");
    await call(two, "CreativeOpen", { path: b, show: true }, `Opened Own-b.png in the Photo panel of session ${one}`);
    await named(ctx, PHOTO, "Own-b.png");
    for (const [name, colour] of [["Own-a.png", red], ["Own-b.png", blue]] as const) if (!same(bytesOf(join(folder, name)), solidPng(16, 12, colour))) fail(`${name}, which was only opened, changed on disk`);
    await closePanel(ctx, PHOTO);
    return `creative ${osName()}: two sessions with a picture each, PhotoCraft's command-line program: Own-a.psd is ${ca}, Own-b.psd ${cb}, each the inverse of its own; a save over the other's picture and over a .psd the other had saved since was refused; with Own-a.png changed and unsaved in the Photo panel the second session's Own-b.png opened as its own copy, was refused in the panel, and was shown there with show: true once that work was saved; both pictures are byte-identical`;
  })();
}


// ---- the Photo library: LightCraft's web build in its own panel (plugins/creative/client/library.ts, host/library.ts) ----
// A fresh library is empty; counts are relative all the same, and the photos added are found by NAME.

const LIB_JPG = "Library-cat.jpg";
const LIB_PNG = "Library-dog.png";
const LIB_PRESS = "Library-press.png";
const NOTICE_START = "Adding a photo copies it into Photo library's own storage inside MOSS";
const NOT_OVER = "Export writes a new file, never over an existing one";

interface LibState { jpg?: Uint8Array; png?: Uint8Array; jpgId?: number; pngId?: number; notice?: string; before?: number }
const lib: LibState = {};

const libStatus = async (ctx: ExampleCtx): Promise<string> => (await tool(ctx, "LibraryStatus", {})).text;
const photoCount = (status: string): number | undefined => {
  const m = /^panel[^\n]*, (\d+) photos/m.exec(status);
  return m === null ? undefined : Number(m[1]);
};

/** The id the library gives a photo, by its name (the list's own line: `<id> <name> …`). */
async function libId(ctx: ExampleCtx, name: string): Promise<number> {
  const list = (await tool(ctx, "LibraryList", { search: name })).text;
  const m = new RegExp(`^(\\d+) ${name.replace(/\./g, "\\.")}`, "m").exec(list);
  if (m === null) fail(`${name} isn't in the library's list: ${list.slice(0, 200)}`);
  return Number(m![1]);
}

/** A JPEG the browser itself makes (a canvas), as the probe's photos were. */
async function browserJpeg(ctx: ExampleCtx): Promise<Uint8Array> {
  const expr = "(async () => { const c = document.createElement('canvas'); c.width = 96; c.height = 64; const g = c.getContext('2d'); g.fillStyle = '#d27a2c'; g.fillRect(0, 0, 96, 64); g.fillStyle = '#2c5fd2'; g.fillRect(10, 10, 40, 30); const b = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9)); const a = new Uint8Array(await b.arrayBuffer()); let s = ''; for (const x of a) s += String.fromCharCode(x); return btoa(s); })()";
  const got = await inLayer<string>(ctx, expr);
  if (got === undefined) return fail("no frame of the plugin could make a JPEG");
  return new Uint8Array(Buffer.from(got!.value, "base64"));
}

const magic = (b: Uint8Array): string => {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "png";
  if (b[0] === 0x49 && b[1] === 0x49 && b[2] === 0x2a && b[3] === 0) return "tif";
  if (b[0] === 0x4d && b[1] === 0x4d && b[2] === 0 && b[3] === 0x2a) return "tif";
  if (Buffer.from(b.subarray(0, 4)).toString() === "RIFF" && Buffer.from(b.subarray(8, 12)).toString() === "WEBP") return "webp";
  if (b[0] === 0x50 && b[1] === 0x4b) return "zip";
  return "";
};

const noticeText = async (ctx: ExampleCtx): Promise<string> => (await inLayer<string>(ctx, "(document.querySelector('[data-library-notice]') || {}).textContent || ''"))?.value ?? "";
const libProblem = async (ctx: ExampleCtx): Promise<string> => (await inLayer<string>(ctx, "(document.querySelector('[data-library-problem]') || {}).textContent || ''"))?.value ?? "";

/** The plugin's own data folder (`<home>/plugin-data/<id>/`): where the library's backup is kept. */
const backupFile = (ctx: ExampleCtx): string => join(ctx.home, "plugin-data", PLUGIN_ID, "library-backup.zip");

async function libraryFiles(ctx: ExampleCtx): Promise<string> {
  const folder = need();
  lib.png ??= solidPng(64, 48, [40, 120, 200]);
  lib.jpg ??= await browserJpeg(ctx);
  for (const [name, bytes] of [[LIB_JPG, lib.jpg], [LIB_PNG, lib.png], [LIB_PRESS, solidPng(32, 24, [200, 90, 30])]] as const) if (!existsSync(join(folder, name))) writeFileSync(join(folder, name), bytes);
  return folder;
}

/** Row 1: the editor fetched and started, the sentence, two photos added by the bot, an edit, the originals unchanged. */
export async function creativeLibraryAddStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("library-add", async () => {
    need();
    const ms = await editorUp(ctx, PHOTOS);
    lib.notice = await until("the sentence about where the photos live", 30_000, async () => ((await noticeText(ctx)) !== "" ? await noticeText(ctx) : undefined));
    out(`library notice=${JSON.stringify(lib.notice).slice(0, 300)}`);
    if (!lib.notice.startsWith(NOTICE_START)) fail(`the sentence shown is ${JSON.stringify(lib.notice.slice(0, 200))}`);
    const folder = await libraryFiles(ctx);
    const jpgFile = join(folder, LIB_JPG);
    const pngFile = join(folder, LIB_PNG);
    const sent = { jpg: bytesOf(jpgFile), png: bytesOf(pngFile) };
    if (magic(sent.jpg) !== "jpg") fail(`the browser's JPEG starts ${Array.from(sent.jpg.subarray(0, 4)).join(",")}`);
    const status0 = await libStatus(ctx);
    lib.before = photoCount(status0);
    out(`library status_before=${status0.replace(/\n/g, " | ").slice(0, 400)}`);
    for (const name of [LIB_JPG, LIB_PNG]) {
      const added = await tool(ctx, "LibraryAdd", { path: await treePath(ctx, name) });
      if (!added.text.startsWith(`Added ${name} to the library as photo`)) fail(`LibraryAdd ${name}: ${added.text.slice(0, 200)}`);
    }
    lib.jpgId = await libId(ctx, LIB_JPG);
    lib.pngId = await libId(ctx, LIB_PNG);
    // What the tool's own words name: every setting, and all of one photo's, as they come.
    for (const [command, params, starts] of [["develop.controls", {}, /^\[\s*\{[^}]*"section":/], ["develop.get", { id: lib.jpgId }, /^\{\s*"bw_mix":/]] as const) {
      const r = await tool(ctx, "LibraryExecute", { command, params }, true);
      if (r.isError || !starts.test(r.text)) fail(`LibraryExecute ${command}: ${r.text.slice(0, 200)}`);
    }
    // The editor's own list of commands, with what each takes.
    const rate = await tool(ctx, "LibraryCommands", { search: "photo.rate" }, true);
    out(`library commands=${rate.text.replace(/\n/g, " | ").slice(0, 300)}`);
    if (rate.isError || !/^\d+ of \d{3,} commands matching "photo\.rate":\n(?:.*\n)*photo\.rate {2}\S.*rating/.test(rate.text)) fail(`LibraryCommands photo.rate: ${rate.text.slice(0, 300)}`);
    const edit = await tool(ctx, "LibraryExecute", { command: "develop.set", params: { values: { "light.exposure": 0.8 }, ids: [lib.jpgId] } });
    out(`library edit=${edit.text.slice(0, 100)}`);
    const seen = (await tool(ctx, "LibraryInspect", { id: lib.jpgId })).text;
    out(`library inspect=${seen.replace(/\n/g, " | ")}`);
    if (!/exposure 0\.8/.test(seen)) fail(`the exposure edit isn't there: ${seen}`);
    const status1 = await libStatus(ctx);
    const grew = (photoCount(status1) ?? 0) - (lib.before ?? 0);
    out(`library status_after=${status1.replace(/\n/g, " | ").slice(0, 400)}`);
    if (grew !== 2) fail(`the library grew by ${grew}, not 2 (before ${lib.before}, after ${photoCount(status1)})`);
    if (!same(bytesOf(jpgFile), sent.jpg) || !same(bytesOf(pngFile), sent.png)) fail("a photo on disk changed");
    out(`library originals_unchanged=true jpg_sha=${sha(sent.jpg)} png_sha=${sha(sent.png)}`);
    await ctx.pictureOpenEditor?.("photos");
    return `creative ${osName()}: the Photo library's editor was fetched by the engine and started (${Math.round(ms / 1000)} s); the sentence "${lib.notice.slice(0, 60)}…" was shown; ${LIB_JPG} and ${LIB_PNG} were added (the library grew by ${grew}: ${lib.before} to ${photoCount(status1)}), the exposure edit reads 0.8, and both originals on disk are byte-identical`;
  })();
}

/** Row 2: closed and opened again, the library still holds the photos and the edit. */
export async function creativeLibraryCloseStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("library-close", async () => {
    need();
    if (lib.jpgId === undefined) fail("needs the row before (the photos were not added)");
    // The library keeps every change by itself; the save key must not take one away.
    out(`library key_pressed=${await pressSaveKey(ctx, PLUGIN_ID, `${PHOTOS.root} canvas`)}`);
    await sleep(1500);
    await closePanel(ctx, PHOTOS);
    if (await isOpen(ctx, PHOTOS)) fail("the Photo library panel didn't close");
    await sleep(1500);
    await editorUp(ctx, PHOTOS);
    const idJpg = await libId(ctx, LIB_JPG);
    const idPng = await libId(ctx, LIB_PNG);
    const seen = (await tool(ctx, "LibraryInspect", { id: idJpg })).text;
    out(`library after_close ids=${idJpg},${idPng} inspect=${seen.replace(/\n/g, " | ")}`);
    if (!/exposure 0\.8/.test(seen)) fail(`the edit is gone after the panel was closed and opened again: ${seen}`);
    const notice = await noticeText(ctx);
    out(`library notice_after_reopen=${JSON.stringify(notice)}`);
    if (notice !== "") fail("the once-only sentence was shown again after a reopen");
    return `creative ${osName()}: the Photo library panel closed and opened again still holds ${LIB_JPG} (id ${idJpg}) with its exposure edit and ${LIB_PNG} (id ${idPng}); the sentence is not shown again`;
  })();
}

/** Row 3: the exports, and the refusal over the source photo. */
export async function creativeLibraryExportStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("library-export", async () => {
    const folder = need();
    const id = lib.jpgId ?? fail("needs the first library row");
    await editorUp(ctx, PHOTOS);
    const seen: string[] = [];
    for (const ext of ["jpg", "png", "tif", "webp"]) {
      const name = `Library-out.${ext}`;
      const r = await tool(ctx, "LibraryExport", { id, path: await treePath(ctx, name) });
      if (!r.text.startsWith("Exported photo")) fail(`LibraryExport .${ext}: ${r.text.slice(0, 200)}`);
      const b = bytesOf(join(folder, name));
      out(`library export_${ext} bytes=${b.length} magic=${magic(b) || "none"}`);
      if (magic(b) !== ext) fail(`the .${ext} export starts ${Array.from(b.subarray(0, 12)).join(",")} (${magic(b) || "no known type"})`);
      seen.push(`${ext}:${b.length}B`);
    }
    const before = bytesOf(join(folder, LIB_JPG));
    const over = await tool(ctx, "LibraryExport", { id, path: await treePath(ctx, LIB_JPG) }, true);
    out(`library export_over_source isError=${over.isError} text=${over.text.slice(0, 200)}`);
    if (!over.isError || !over.text.startsWith(NOT_OVER)) fail(`an export over the source photo: ${over.text.slice(0, 200)}`);
    if (!same(bytesOf(join(folder, LIB_JPG)), before)) fail("the photo changed though the export was refused");
    const avif = await tool(ctx, "LibraryExport", { id, path: await treePath(ctx, "Library-out.avif") }, true);
    if (!avif.isError || !/exports \.jpg, \.png, \.tif or \.webp files; Library-out\.avif isn't one/.test(avif.text)) fail(`an .avif export wasn't refused in plain words: ${avif.text.slice(0, 200)}`);
    if (existsSync(join(folder, "Library-out.avif"))) fail("an .avif file was written");
    return `creative ${osName()}: exports written to new paths and told by their first bytes (${seen.join(", ")}); an export over ${LIB_JPG} was refused with "${over.text.slice(0, 70)}…" and the photo is byte-identical; an .avif was refused`;
  })();
}

/** Row 4: Files offers the way in and keeps the stock preview. */
export async function creativeLibraryOpenStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("library-open", async () => {
    need();
    await selectInFiles(ctx, LIB_PNG);
    await until("the Files panel's Open in Photo library", 30_000, async () => ((await inLayerHas(ctx, "[data-creative-open][data-creative-preview=lightcraft]")) ? true : undefined));
    out("library open_offered=Open in Photo library");
    const own = (await inLayer<boolean>(ctx, "!!document.querySelector('[data-creative-preview]:not([data-creative-open])')")) !== undefined;
    const stock = await inTreeHas(ctx, ".cl-files__preview");
    out(`library plugin_preview=${own} stock_preview_shown=${stock}`);
    if (own) fail("the plugin offers a preview for an image (the stock preview must stay)");
    if (!stock) fail("the Files panel shows no stock preview for the image");
    await selectInFiles(ctx, LIB_PRESS);
    await pressInLayer(ctx, "Open in Photo library for the second image", "[data-creative-open][data-creative-preview=lightcraft] button", "Open in Photo library", 30_000);
    await editorUp(ctx, PHOTOS);
    await until(`${LIB_PRESS} in the library`, 60_000, async () => {
      const list = (await tool(ctx, "LibraryList", { search: LIB_PRESS }, true)).text;
      return list.includes(LIB_PRESS) && !list.startsWith("0 of") ? true : undefined;
    });
    return `creative ${osName()}: the Files panel offered "Open in Photo library" for ${LIB_PNG} with its stock image preview still shown (the plugin draws none), and pressing it for ${LIB_PRESS} added that photo to the library`;
  })();
}

/** Row 5: a backup through MOSS's files, the library's own kept backup, the sentence once. */
export async function creativeLibraryBackupStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  return guard("library-backup", async () => {
    const folder = need();
    const first = lib.notice ?? fail("needs the first library row");
    await editorUp(ctx, PHOTOS);
    const r = await tool(ctx, "LibraryBackup", { path: await treePath(ctx, "Library-backup.zip") });
    if (!r.text.startsWith("Backed up the library")) fail(`LibraryBackup: ${r.text.slice(0, 200)}`);
    const b = bytesOf(join(folder, "Library-backup.zip"));
    out(`library backup_to_path bytes=${b.length} magic=${magic(b) || "none"}`);
    if (magic(b) !== "zip") fail(`the backup starts ${Array.from(b.subarray(0, 4)).join(",")}, not a zip`);
    // The library's own backup, kept in the plugin's data folder after the changes (a quiet time of a few seconds, then in pieces).
    const status = await until("the library's own backup", 120_000, async () => {
      const t = await libStatus(ctx);
      return /backed up: yes, \d+ bytes/.test(t) ? t : undefined;
    });
    const line = /backed up: yes[^\n]*/.exec(status)![0];
    out(`library kept_backup=${line}`);
    const kept = bytesOf(backupFile(ctx));
    if (magic(kept) !== "zip") fail(`the kept backup file starts ${Array.from(kept.subarray(0, 4)).join(",")}`);
    // The sentence was shown on the first open (row 1) and is not shown again after another close and open.
    await closePanel(ctx, PHOTOS);
    await sleep(1000);
    await editorUp(ctx, PHOTOS);
    const again = await noticeText(ctx);
    out(`library notice_first=${JSON.stringify(first.slice(0, 80))} notice_after_reopen=${JSON.stringify(again)}`);
    if (again !== "") fail("the once-only sentence was shown again");
    return `creative ${osName()}: LibraryBackup wrote a zip (${b.length} bytes) to a new path through MOSS's files; the library's own backup is kept in the plugin's data folder (${line}, ${kept.length} bytes on disk); the sentence "${first.slice(0, 50)}…" was shown once and not again after a reopen`;
  })();
}

/** What the panel's own card over the library says (`made`: exported files that wait; `lost`: ones that went with MOSS). */
const libCard = async (ctx: ExampleCtx, card: "made" | "lost"): Promise<string> => (await inLayer<string>(ctx, `(document.querySelector('[data-library-${card}] p') || {}).textContent || ''`))?.value ?? "";

/** The editor's own export of a photo to a file, as its export window makes it: the panel then asks where it goes. */
async function exportInEditor(ctx: ExampleCtx, id: number, name: string): Promise<void> {
  const did = await inLayer<string>(ctx, `window.lightcraft === undefined ? '' : window.lightcraft.command('app.export', JSON.stringify({ path: ${JSON.stringify(name)}, ids: [${id}] })).then(() => 'exported')`);
  if (did === undefined) fail(`the editor didn't export ${name}`);
}

/** Row 6: exported photos that wait, and MOSS quits. */
export async function creativeLibraryWaitingStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  if (ctx.restartApp === undefined) { console.error(SKIPPED_NO_APP); return SKIPPED_NO_APP; }
  return guard("library-waiting", async () => {
    need();
    const session = run.session ?? fail("no coding session"), restart = ctx.restartApp ?? fail("this run's app can't be restarted");
    await editorUp(ctx, PHOTOS);
    const cat = await libId(ctx, LIB_JPG), dog = await libId(ctx, LIB_PNG);
    await exportInEditor(ctx, cat, "Quit-cat.jpg");
    await exportInEditor(ctx, dog, "Quit-dog.jpg");
    const waits = async (what: string, card: "made" | "lost", text: string) => await until(what, 60_000, async () => ((await libCard(ctx, card)) === text ? true : undefined), async () => `the card: ${JSON.stringify(await libCard(ctx, card))}`);
    await waits("the panel's question for the two photos", "made", "2 photos are ready.");
    const logged = ctx.appLog().length;
    writeFileSync(join(ctx.root, UNIT_QUIT_FILE), "cancel");
    await until("the quit question, answered Keep open", 30_000, async () => (/unsaved work in 1 panel\(s\), kept open/.test(ctx.appLog().slice(logged)) ? true : undefined));
    await sleep(2_000);
    if ((await libCard(ctx, "made")) !== "2 photos are ready.") fail(`after Keep open the panel says ${JSON.stringify(await libCard(ctx, "made"))}`);
    const folder = join(ctx.userHome, "photos-kept-open"), picks = join(ctx.root, UNIT_FILE_PICKS);
    mkdirSync(folder, { recursive: true });
    writeFileSync(picks, `folder=${folder}\n`);
    try {
      await pressInLayer(ctx, "Save them…", "[data-library-made] button", "Save them…");
      await waits("the question answered", "made", "");
    } finally { writeFileSync(picks, ""); }
    const saved = ["Quit-cat.jpg", "Quit-dog.jpg"].map((n) => { const f = join(folder, n); return existsSync(f) ? magic(bytesOf(f)) : "missing"; });
    out(`library quit_asked_and_kept_open=true saved_after=${saved.join(",")}`);
    if (saved.some((m) => m !== "jpg")) fail(`after Keep open, Save them… wrote ${saved.join(" and ")}`);
    // MOSS ended as a logout on Linux or a crash ends it: nobody is asked.
    await until("the kept backup to settle", 120_000, async () => {
      const t = await libStatus(ctx);
      return /backed up: yes, \d+ bytes/.test(t) && !/backup: being written/.test(t) ? t : undefined;
    });
    await exportInEditor(ctx, dog, "Quit-dog.jpg");
    await waits("the panel's question for the one photo", "made", "Quit-dog.jpg is ready.");
    await sleep(1_000);
    await restart();
    await toCodingSession(ctx.cdp, session, (what, selector, text, ms) => pressInTree(ctx, what, selector, text, ms));
    await editorUp(ctx, PHOTOS);
    const lost = "Quit-dog.jpg wasn't saved last time. Export it again if you want it.";
    await waits("the library's word on the photo that wasn't saved", "lost", lost);
    await pressInLayer(ctx, "OK", "[data-library-lost] button", "OK");
    await waits("the word gone", "lost", "");
    await libId(ctx, LIB_PNG);
    return `creative ${osName()}: with two exported photos waiting, Quit asked first and Keep open left both there: Save them… wrote them as .jpg files into the folder picked; MOSS ended with no question while one more waited, and the library said "${lost}" when it opened again, until OK; the photo itself was still in the library`;
  })();
}

/** Row 7: an app restart, the library comes back from its kept backup. */
export async function creativeLibraryRestartStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  if (ctx.restartApp === undefined) { console.error(SKIPPED_NO_APP); return SKIPPED_NO_APP; }
  return guard("library-restart", async () => {
    need();
    const session = run.session ?? fail("no coding session");
    if (lib.jpgId === undefined) fail("needs the first library row");
    const restart = ctx.restartApp ?? fail("this run's app can't be restarted");
    // Every change so far is in the kept backup: the status says it is backed up, and the file is a zip.
    await until("the kept backup to settle", 120_000, async () => {
      const t = await libStatus(ctx);
      return /backed up: yes, \d+ bytes/.test(t) && !/backup: being written/.test(t) ? t : undefined;
    });
    // Closed, so no write can follow (a closed panel has no timer); the file read now is the one kept through the restart.
    await closePanel(ctx, PHOTOS);
    await sleep(2_000);
    const before = bytesOf(backupFile(ctx));
    if (magic(before) !== "zip") fail(`the kept backup starts ${Array.from(before.subarray(0, 4)).join(",")}`);
    out(`library before_restart backup_bytes=${before.length} sha=${sha(before)}`);
    await restart();
    out("library app_restarted=true");
    const after = existsSync(backupFile(ctx)) ? bytesOf(backupFile(ctx)) : undefined;
    if (after === undefined || !same(after, before)) fail(`the backup file after the restart: ${after === undefined ? "gone" : `${after.length} bytes, not the ${before.length} kept`}`);
    out("library backup_file_after_restart=still there, same bytes");
    await toCodingSession(ctx.cdp, session, (what, selector, text, ms) => pressInTree(ctx, what, selector, text, ms));
    const ms = await editorUp(ctx, PHOTOS);
    const idJpg = await libId(ctx, LIB_JPG);
    const idPng = await libId(ctx, LIB_PNG);
    const seen = (await tool(ctx, "LibraryInspect", { id: idJpg })).text;
    out(`library after_restart ready_ms=${ms} ids=${idJpg},${idPng} inspect=${seen.replace(/\n/g, " | ")}`);
    // The editor's own active library: a restored one (`library-restored-<ms>`) proves the restore at open ran, not only that the photos are listed.
    const stats = (await tool(ctx, "LibraryExecute", { command: "web.stats" })).text;
    const active = /"library":\s*"([^"]+)"/.exec(stats)?.[1] ?? "unknown";
    out(`library active_library=${active} photo=${LIB_JPG} found_again=${idJpg}`);
    if (!/^library-restored-\d+$/.test(active)) fail(`the editor's active library is ${active}, not a restored one`);
    if (!/exposure 0\.8/.test(seen)) fail(`the edit didn't come back: ${seen}`);
    const problem = await libProblem(ctx);
    if (problem !== "") fail(`the panel says: ${problem}`);
    return `creative ${osName()}: the backup file (${before.length} bytes) was still in the plugin's data folder after the app was quit and started again, and the Photo library panel opened holds ${LIB_JPG} with its exposure edit (0.8) and ${LIB_PNG}, brought back from it (the editor reports its active library as ${active})`;
  })();
}

/** Row 8: a kept backup that is not a zip: said plainly, the file untouched. */
export async function creativeLibraryBrokenStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  if (ctx.restartApp === undefined) { console.error(SKIPPED_NO_APP); return SKIPPED_NO_APP; }
  return guard("library-broken", async () => {
    need();
    const session = run.session ?? fail("no coding session");
    const restart = ctx.restartApp ?? fail("this run's app can't be restarted");
    const junk = new TextEncoder().encode("this is not a zip file, only some text");
    // The panel from the row before is closed first: no write of its own can replace the file before the app is quit.
    await closePanel(ctx, PHOTOS);
    await sleep(2_000);
    writeFileSync(backupFile(ctx), junk);
    await restart();
    await toCodingSession(ctx.cdp, session, (what, selector, text, ms) => pressInTree(ctx, what, selector, text, ms));
    await editorUp(ctx, PHOTOS);
    const problem = await until("the panel's sentence about the restore", 60_000, async () => ((await libProblem(ctx)) !== "" ? await libProblem(ctx) : undefined));
    out(`library problem=${problem.slice(0, 300)}`);
    if (!problem.startsWith("The library could not be brought back from its backup: the kept backup isn't a zip file.")) fail(`the panel says ${JSON.stringify(problem.slice(0, 200))}`);
    const status = await libStatus(ctx);
    out(`library status=${status.replace(/\n/g, " | ").slice(0, 400)}`);
    if (!/restore: FAILED/.test(status)) fail(`LibraryStatus doesn't say the restore failed: ${status.slice(0, 200)}`);
    await sleep(8_000);
    const kept = bytesOf(backupFile(ctx));
    if (!same(kept, junk)) fail(`the kept file changed (${kept.length} bytes, not ${junk.length})`);
    return `creative ${osName()}: with a kept backup that was not a zip the panel said "${problem.slice(0, 110)}…", LibraryStatus said the restore failed, and the file's ${junk.length} bytes are unchanged`;
  })();
}

/** The last row: unsaved work comes back after the app ended (Vector) and after the panel's page did (Design). */
export async function creativeKeptStep(ctx: ExampleCtx): Promise<string> {
  if (!onRunner()) { console.error(SKIPPED_OFF_GITHUB); return SKIPPED_OFF_GITHUB; }
  if (ctx.restartApp === undefined) { console.error(SKIPPED_NO_APP); return SKIPPED_NO_APP; }
  return guard("kept", async () => {
    const folder = need(), session = run.session ?? fail("no coding session"), restart = ctx.restartApp!;
    const of = (p: PanelSel) => ({ plugin: PLUGIN_ID, root: p.root, title: p.title }), note = (p: PanelSel) => `${p.root} [data-creative-note]`;
    const svg = join(folder, "Kept.svg");
    writeFileSync(svg, smallSvg("Kept"));
    const svgBefore = bytesOf(svg), shapes = (b: Uint8Array) => shapeCount(new TextDecoder().decode(b));
    await editorUp(ctx, VECTOR);
    await tool(ctx, "CreativeOpen", { path: await treePath(ctx, "Kept.svg"), app: "vector", discard: true });
    await named(ctx, VECTOR, "Kept.svg");
    await tool(ctx, "CreativeExecute", { app: "vector", command: "shape.rectangle", params: { x: 20, y: 20, width: 40, height: 30 } });
    const vectorMs = await copied(ctx, of(VECTOR));
    await restart();
    await toCodingSession(ctx.cdp, session, (what, selector, text, ms) => pressInTree(ctx, what, selector, text, ms));
    await editorUp(ctx, VECTOR);
    const vector = await cameBack(ctx, of(VECTOR), note(VECTOR), "vector");
    await named(ctx, VECTOR, "Kept.svg");
    if (!same(svgBefore, bytesOf(svg))) fail("the .svg on disk changed though nothing was saved");
    await tool(ctx, "CreativeSave", { app: "vector", path: await treePath(ctx, "Kept-out.svg") });
    const [was, now] = [shapes(svgBefore), shapes(bytesOf(join(folder, "Kept-out.svg")))];
    out(`kept vector copied_after_ms=${vectorMs} shapes=${was}->${now} said=${vector}`);
    if (now <= was) fail(`the saved drawing holds ${now} shapes, and the opened one held ${was}`);

    const design = join(folder, DESIGN_FIGCRAFT), designBefore = bytesOf(design);
    await editorUp(ctx, DESIGN);
    await tool(ctx, "CreativeOpen", { path: await treePath(ctx, DESIGN_FIGCRAFT), app: "design", discard: true });
    await named(ctx, DESIGN, DESIGN_FIGCRAFT);
    await addBox(ctx, "Kept box");
    const designMs = await copied(ctx, of(DESIGN));
    await stopPage(ctx, of(DESIGN));
    const said = await cameBack(ctx, of(DESIGN), note(DESIGN), "design");
    await named(ctx, DESIGN, DESIGN_FIGCRAFT);
    if (!same(designBefore, bytesOf(design))) fail("the .figcraft on disk changed though nothing was saved");
    const outline = await tool(ctx, "CreativeInspect", { app: "design", params: { outline: true, allPages: true } });
    if (!/"name":\s*"Kept box"/.test(outline.text)) fail(`after "${said}" the design doesn't hold the shape: ${outline.text.slice(0, 300)}`);
    await tool(ctx, "CreativeSave", { app: "design" });
    if (same(designBefore, bytesOf(design))) fail("the save of the design that came back wrote nothing");
    out(`kept design copied_after_ms=${designMs} said=${said}`);
    return `creative ${osName()}: Vector after MOSS ended with no question: "${vector}", ${was} shapes on disk as before and ${now} in the saved copy; Design after its page stopped: "${said}", the shape was there and CreativeSave wrote it into ${DESIGN_FIGCRAFT}`;
  })();
}
