// Names out (vendor/craft/README.md): a Craft editor MOSS builds carries none of the ArtCraft marks, no help or Discord
// link and no update check. Run on the craft-build outputs; every hit is printed with its file, offset and the readable
// text around it, and any hit fails. The licence and notice files are the exception: they must name their authors.
//
//   bun scripts/craft/names.ts <folder>...
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";

/** What must not be in a shipped file, and how it is matched. */
export const FORBIDDEN: readonly { name: string; re: RegExp }[] = [
  { name: "ArtCraft", re: /ArtCraft/g },
  { name: "Discord", re: /Discord|discord\.(gg|com)/g },
  { name: "getartcraft", re: /getartcraft/gi },
  { name: "an update check's endpoint", re: /releases\/latest|artcraft-services|craft-launcher/g },
];

/** LightCraft's own display name, forbidden in its build folder (`craft-lightcraft-web`): its welcome tour
 *  carried "Welcome to LightCraft" into the panel, and a visible upstream name is a name out however it is
 *  drawn. VectorCraft and PdfCraft keep the shared list above: their display names also live in internal
 *  strings no panel draws (error prefixes, a PDF producer mark), which is a rename of its own. */
export const EDITOR_NAMES: Readonly<Record<string, string>> = {
  lightcraft: "LightCraft",
};

/** The forbidden list for one output folder: the shared marks, plus its own editor's display name. */
export function forbiddenFor(dir: string): readonly { name: string; re: RegExp }[] {
  const m = /^craft-([a-z]+)-web$/.exec(basename(dir));
  const display = m !== null ? EDITOR_NAMES[m[1]!] : undefined;
  return display === undefined ? FORBIDDEN : [...FORBIDDEN, { name: display, re: new RegExp(display, "g") }];
}

/** The files that must name the upstream authors: the licences, the notices and MOSS's own line. */
export const NOTICE_FILE = /^(LICENSE|NOTICE|COPYING)([-._].*)?$|^MOSS-NOTICE\.txt$/i;

export interface Hit {
  file: string;
  offset: number;
  name: string;
  context: string;
}

function* files(dir: string): Generator<string> {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* files(p);
    else if (e.isFile()) yield p;
  }
}

/** The readable text around `at`: printable ASCII kept, anything else a dot. */
function around(bytes: Uint8Array, at: number, len: number): string {
  const from = Math.max(0, at - 40);
  const to = Math.min(bytes.length, at + len + 40);
  let out = "";
  for (let i = from; i < to; i++) {
    const b = bytes[i]!;
    out += b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : ".";
  }
  return out;
}

/** Every forbidden name in the files under `dirs` (binary files read as Latin-1, so a string in a wasm or an
 *  executable is found where it sits; a Windows program also as UTF-16, as its version details and system calls
 *  hold their text), notice files left out. */
export function nameHits(dirs: readonly string[]): Hit[] {
  const hits: Hit[] = [];
  for (const dir of dirs) {
    const forbidden = forbiddenFor(dir);
    for (const file of statSync(dir).isDirectory() ? files(dir) : [dir]) {
      if (NOTICE_FILE.test(basename(file))) continue;
      const bytes = readFileSync(file);
      const text = bytes.toString("latin1");
      for (const f of forbidden) {
        for (const m of text.matchAll(f.re)) hits.push({ file, offset: m.index ?? 0, name: f.name, context: around(bytes, m.index ?? 0, m[0].length) });
      }
      // A UTF-16 string may begin at an even or an odd place in the file.
      for (const from of file.endsWith(".exe") ? [0, 1] : []) {
        const wide = bytes.subarray(from).toString("utf16le");
        for (const f of forbidden) {
          for (const m of wide.matchAll(f.re)) hits.push({ file, offset: from + 2 * (m.index ?? 0), name: f.name, context: `${m[0]} (UTF-16)` });
        }
      }
    }
  }
  return hits;
}

if (import.meta.main) {
  const dirs = process.argv.slice(2);
  if (dirs.length === 0) {
    console.error("usage: bun scripts/craft/names.ts <folder>...");
    process.exit(64);
  }
  const hits = nameHits(dirs);
  // Each text once (a name repeated in one string table is one line), at most 400 lines.
  const seen = new Set<string>();
  for (const h of hits) {
    const key = `${h.name}|${h.context}`;
    if (seen.has(key) || seen.size >= 400) continue;
    seen.add(key);
    console.log(`[names] ${h.file} @${h.offset} ${h.name}: ${h.context}`);
  }
  const per = new Map<string, number>();
  for (const h of hits) per.set(h.name, (per.get(h.name) ?? 0) + 1);
  console.log(`[names] ${hits.length} hit(s)${hits.length > 0 ? `: ${[...per].map(([n, c]) => `${n} ${c}`).join(", ")}` : ""}`);
  if (hits.length > 0) process.exit(1);
}
