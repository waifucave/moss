// The command-line program MOSS ships of a Craft editor (vendor/craft/README.md), from its cargo build: the program, the
// licence and notice files of the editor, of every face built into it and of its translations, and MOSS's own line. MOSS's
// bots work with it while the editor's panel is closed. Runs on the build's runner, for every system.
//
//   bun scripts/craft/stage-cli.ts --editor <id> --target <target> --src <patched checkout> --out <folder>
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { craftFontsFor, libsPatchesFor, manifestRows, readPins, type FontRow, type Pins } from "./prepare";
import { assetNotice, BASED_ON, fontLicences, fontNotice } from "./stage-web";

/** The editors whose command-line program MOSS builds and ships (`program` in pins.json). */
export const programEditors = (pins: Pins = readPins()): string[] => Object.entries(pins.editors).filter(([, e]) => e.program === true).map(([id]) => id);

/** The craft-fonts faces an editor's program is built with, by the rule of its font crate's build.rs for a native build: Documents
 *  takes every face of its manifest, Slides every one but the families its build leaves out. */
export function programFaces(editor: string, rows: readonly FontRow[]): FontRow[] {
  if (editor !== "deckcraft") return [...rows];
  return rows.filter((r) => !["Source Sans 3", "Source Serif 4"].includes(r.family) && !/^(Source Han|Noto (Sans|Serif|Sans Mono) CJK)/.test(r.family));
}

const mb = (n: number): string => `${(n / 1_000_000).toFixed(1)} MB`;

function main(argv: string[]): void {
  const flag = (n: string): string => {
    const i = argv.indexOf(n);
    const v = i >= 0 ? argv[i + 1] : undefined;
    if (v === undefined) throw new Error(`${n} is required`);
    return v;
  };
  const [editor, target, src, out] = [flag("--editor"), flag("--target"), flag("--src"), flag("--out")];
  const pins = readPins();
  const pin = pins.editors[editor];
  if (pin?.program !== true) throw new Error(`MOSS ships no command-line program of ${editor}`);
  mkdirSync(out, { recursive: true });
  const put = (from: string, name: string): void => {
    if (!existsSync(from)) throw new Error(`${from} isn't there (${name})`);
    cpSync(from, join(out, name));
  };
  const program = `${editor}-cli${target === "windows-x64" ? ".exe" : ""}`;
  put(join(src, "target", "release", program), program);
  for (const f of ["LICENSE-MIT", "LICENSE-APACHE", "NOTICE"]) put(join(src, f), f);
  for (const [name, from] of Object.entries(pin.assets?.notices ?? {})) put(join(src, from), name);
  let fonts = "";
  const size = statSync(join(out, program)).size;
  const c = craftFontsFor(pins, editor);
  if (c !== undefined) {
    const dir = join(src, "..", "craft-fonts");
    const faces = programFaces(editor, Object.keys(c.manifests).flatMap((m) => manifestRows(readFileSync(join(dir, m), "utf8"))));
    const licences = fontLicences(faces);
    for (const [name, from] of Object.entries(licences)) put(join(dir, from), name);
    fonts = fontNotice(c, faces, licences);
    let [raw, packed] = [0, 0];
    for (const f of faces) {
      const bytes = readFileSync(join(dir, f.file));
      const small = deflateRawSync(bytes, { level: 9 }).length;
      raw += bytes.length;
      packed += small;
      console.log(`[stage] face ${f.family} ${f.style}: ${mb(bytes.length)}, ${mb(small)} packed`);
    }
    console.log(`[stage] ${program}'s ${faces.length} faces: ${mb(raw)}, ${mb(packed)} packed`);
  }
  if (pin.i18n !== undefined) {
    const dir = join(src, "..", "craft-i18n");
    for (const f of ["LICENSE-MIT", "LICENSE-APACHE", "ATTRIBUTION.md"]) put(join(dir, f), f === "ATTRIBUTION.md" ? "NOTICE-I18N.md" : `${f}-I18N`);
  }
  // The faces the editor's own repository holds, and what else it credits.
  for (const n of existsSync(join(src, "assets/fonts")) ? readdirSync(join(src, "assets/fonts")) : [])
    if (/^(OFL|LICENSE)[\w.-]*(\.txt)?$/i.test(n) && !existsSync(join(out, n))) put(join(src, "assets/fonts", n), `LICENSE-FONT-${n}`);
  if (existsSync(join(src, "ATTRIBUTION.md"))) put(join(src, "ATTRIBUTION.md"), "NOTICE-ATTRIBUTION.md");
  const patches = [...libsPatchesFor(pins, editor).map((p) => `libs/${p}`), ...Object.keys(pin.patches).map((p) => `${editor}/${p}`)];
  writeFileSync(join(out, "MOSS-NOTICE.txt"), `${BASED_ON[editor] ?? `Based on ${editor}`}.\nMOSS builds it from ${pin.repo} ${pin.tag} (${pin.commit}) with the changes listed in vendor/craft/README.md of github.com/waifucave/moss-craft: ${patches.join(", ")}.\nLicensed under the MIT licence or the Apache License 2.0 (LICENSE-MIT, LICENSE-APACHE); the upstream notices are in NOTICE.\n${assetNotice(pin.assets)}${fonts}`);
  console.log(`[stage] ${program}: ${mb(size)}, ${mb(deflateRawSync(readFileSync(join(out, program)), { level: 9 }).length)} packed`);
}

if (import.meta.main) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(`[stage] ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
