// The web build MOSS ships of a Craft editor (vendor/craft/README.md), from Trunk's output: only what the page needs (the
// glue module, the wasm, wasm-bindgen's snippets, index.html), MOSS's loader for a page that runs the editor in its own
// document (moss-boot.js, which plugins/office/client/editor.ts loads), what the build is (moss-editor.json) and the
// licence and notice files. Runs on the craft-build runner.
//
//   bun scripts/craft/stage-web.ts --editor <id> --dist <trunk dist> --src <patched checkout> --out <folder>
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { craftFontsFor, embeddedFaces, libsPatchesFor, manifestRows, readPins, type Assets, type CraftFonts, type FontRow } from "./prepare";

/** What MOSS's panel reads first: the files to load and where they come from. */
export interface EditorManifest {
  editor: string;
  version: string;
  commit: string;
  glue: string;
  wasm: string;
  boot: string;
  patches: string[];
}

/** The glue module and the wasm of `editor`'s web output, by name (`<bin>[-hash].js`, `<bin>[-hash]_bg.wasm`): Trunk's
 *  `<editor>-web`, or the wasm-bindgen build's `<editor>_web` (LightCraft's `cargo xtask web`). */
export function pickFiles(editor: string, names: readonly string[]): { glue: string; wasm: string } {
  for (const bin of [`${editor}-web`, `${editor}_web`]) {
    const glue = names.filter((n) => new RegExp(`^${bin}(-[0-9a-f]+)?\\.js$`).test(n));
    const wasm = names.filter((n) => new RegExp(`^${bin}(-[0-9a-f]+)?_bg\\.wasm$`).test(n));
    if (glue.length === 1 && wasm.length === 1) return { glue: glue[0]!, wasm: wasm[0]! };
  }
  throw new Error(`expected one ${editor}-web glue module and one wasm in the build, found ${JSON.stringify(names.filter((n) => /\.(js|wasm)$/.test(n)))}`);
}

/** MOSS's loader: imports the glue (its own relative imports resolve beside it) and leaves it where the panel looks. */
export function bootModule(editor: string, glue: string): string {
  return `// MOSS: the ${editor} web build's glue, for a page that runs the editor in its own document (plugins/office).\nimport * as glue from "./${glue}";\n(globalThis.__mossCraftGlue ??= {})[${JSON.stringify(editor)}] = glue;\n`;
}

/** The notice line for an editor's assets (the web build embeds them): what they are, from where, under which licence file. */
export function assetNotice(a: Assets | undefined): string {
  if (a === undefined || Object.keys(a.notices ?? {}).length === 0) return "";
  const sources = new Map<string, string[]>();
  for (const f of Object.values(a.files).filter((f) => /\.(ttf|otf)$/i.test(f.from))) {
    const at = `github.com/${f.repo ?? a.repo} (${f.commit ?? a.commit})`;
    sources.set(at, [...(sources.get(at) ?? []), f.from.slice(f.from.lastIndexOf("/") + 1)]);
  }
  const said = [...sources].map(([at, faces]) => `${faces.join(", ")} from ${at}`).join(", and ");
  return `The faces ${said} are embedded under the SIL Open Font License 1.1 (${Object.keys(a.notices ?? {}).join(", ")}).\n`;
}

/** The licence files of the craft-fonts faces a web build embeds, by the name the build ships them under (upstream's
 *  `OFL-<folder>.txt`) -> their path in the craft-fonts checkout. */
export function fontLicences(faces: readonly FontRow[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of faces) out[`${f.licence.startsWith("OFL") ? "OFL" : f.licence}-${f.licenceFile.split("/").at(-2)}.txt`] = f.licenceFile;
  return out;
}

/** The notice line for the embedded craft-fonts faces: which, from where, under which licence files. */
export function fontNotice(c: CraftFonts, faces: readonly FontRow[], licences: Record<string, string>): string {
  if (faces.length === 0) return "";
  const kinds = [...new Set(faces.map((f) => f.licence))].map((l) => (l === "OFL-1.1" ? "the SIL Open Font License 1.1" : l)).join(", ");
  return `The text faces ${faces.map((f) => `${f.family} ${f.style}`).join(", ")} are embedded from github.com/${c.repo} (${c.commit}) under ${kinds} (${Object.keys(licences).join(", ")}).\n`;
}

export const BASED_ON: Record<string, string> = {
  figcraft: "Based on FigCraft by the ArtCraft team", gridcraft: "Based on GridCraft by the ArtCraft team",
  vectorcraft: "Based on VectorCraft by the ArtCraft team", pdfcraft: "Based on PdfCraft by the ArtCraft team", lightcraft: "Based on LightCraft by the ArtCraft team",
  wordcraft: "Based on WordCraft by the ArtCraft team", deckcraft: "Based on DeckCraft by the ArtCraft team",
  photocraft: "Based on PhotoCraft by the ArtCraft team", filmcraft: "Based on FilmCraft by the ArtCraft team", effectcraft: "Based on EffectCraft by the ArtCraft team",
};

function main(argv: string[]): void {
  const flag = (n: string): string => {
    const i = argv.indexOf(n);
    const v = i >= 0 ? argv[i + 1] : undefined;
    if (v === undefined) throw new Error(`${n} is required`);
    return v;
  };
  const editor = flag("--editor");
  const dist = flag("--dist");
  const src = flag("--src");
  const out = flag("--out");
  const pins = readPins();
  const pin = pins.editors[editor];
  if (pin === undefined) throw new Error(`no editor ${editor} in pins.json`);
  const names = readdirSync(dist);
  const { glue, wasm } = pickFiles(editor, names);
  mkdirSync(out, { recursive: true });
  // VectorCraft's fetched faces (`fonts/`, its Trunk hook's copy), LightCraft's render worker and separately fetched
  // Chinese face (with its licence text), Film's and Effects' audio worklet and Effects' render worker ship beside the wasm; the page never leaves this folder for them.
  const keep = new Set([glue, wasm, "index.html", "snippets", "fonts", "worker.js", "audio-worklet.js", "lightcraft_zh_hans.otf", "OFL-noto-sans-cjk-sc.txt"]);
  for (const n of names) {
    if (keep.has(n)) cpSync(join(dist, n), join(out, n), { recursive: true });
    else console.log(`[stage] left out ${n}`);
  }
  writeFileSync(join(out, "moss-boot.js"), bootModule(editor, glue));
  const manifest: EditorManifest = { editor, version: pin.tag.replace(/^v/, ""), commit: pin.commit, glue, wasm, boot: "moss-boot.js", patches: [...libsPatchesFor(pins, editor).map((p) => `libs/${p}`), ...Object.keys(pin.patches).map((p) => `${editor}/${p}`)] };
  writeFileSync(join(out, "moss-editor.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  for (const f of ["LICENSE-MIT", "LICENSE-APACHE", "NOTICE"]) {
    if (!existsSync(join(src, f))) throw new Error(`the checkout has no ${f}`);
    cpSync(join(src, f), join(out, f));
  }
  const notices = Object.entries(pin.assets?.notices ?? {});
  for (const [name, from] of notices) {
    if (!existsSync(join(src, from))) throw new Error(`the checkout has no ${from} (an asset's notice)`);
    cpSync(join(src, from), join(out, name));
  }
  let fonts = "";
  const c = craftFontsFor(pins, editor);
  if (c !== undefined) {
    const dir = join(src, "..", "craft-fonts");
    const rows = Object.keys(c.manifests).flatMap((m) => manifestRows(readFileSync(join(dir, m), "utf8")));
    const faces = embeddedFaces(editor, rows);
    if (faces.length === 0) throw new Error("the craft-fonts checkout has no face a web build embeds");
    // VectorCraft fetches its other faces beside the wasm (crates/text/web-fonts.txt): their licence texts ship too.
    const fetched = editor === "vectorcraft" && existsSync(join(src, "crates/text/web-fonts.txt"))
      ? readFileSync(join(src, "crates/text/web-fonts.txt"), "utf8").split("\n").map((l) => l.trim()).filter((l) => l !== "" && !l.startsWith("#"))
        .map((l) => l.split(" | ").map((x) => x.trim())).map((f) => rows.find((r) => r.family === f[1] && r.style === f[2])).filter((r): r is FontRow => r !== undefined)
      : [];
    const licences = fontLicences([...faces, ...fetched]);
    for (const [name, from] of Object.entries(licences)) cpSync(join(dir, from), join(out, name));
    fonts = fontNotice(c, faces, licences);
  }
  if (pin.i18n !== undefined) {
    // The interface's translations and language data are their own repository's, under its licences and notices.
    const dir = join(src, "..", "craft-i18n");
    for (const f of ["LICENSE-MIT", "LICENSE-APACHE", "ATTRIBUTION.md"]) cpSync(join(dir, f), join(out, f === "ATTRIBUTION.md" ? "NOTICE-I18N.md" : `${f}-I18N`));
  }
  // The faces an editor's own repository holds (its interface's), and what else it credits.
  for (const n of existsSync(join(src, "assets/fonts")) ? readdirSync(join(src, "assets/fonts")) : [])
    if (/^(OFL|LICENSE)[\w.-]*(\.txt)?$/i.test(n) && !existsSync(join(out, n))) cpSync(join(src, "assets/fonts", n), join(out, `LICENSE-FONT-${n}`));
  if (existsSync(join(src, "ATTRIBUTION.md"))) cpSync(join(src, "ATTRIBUTION.md"), join(out, "NOTICE-ATTRIBUTION.md"));
  const jpeg = editor === "figcraft" ? "This software is based in part on the work of the Independent JPEG Group.\n" : "";
  writeFileSync(join(out, "MOSS-NOTICE.txt"), `${BASED_ON[editor] ?? `Based on ${editor}`}.\nMOSS builds it from ${pin.repo} ${pin.tag} (${pin.commit}) with the changes listed in vendor/craft/README.md of github.com/waifucave/moss-craft: ${manifest.patches.join(", ")}.\nLicensed under the MIT licence or the Apache License 2.0 (LICENSE-MIT, LICENSE-APACHE); the upstream notices are in NOTICE.\n${jpeg}${assetNotice(pin.assets)}${fonts}`);
  console.log(`[stage] ${out}: ${glue}, ${wasm}, moss-boot.js, moss-editor.json, notices`);
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(`[stage] ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
