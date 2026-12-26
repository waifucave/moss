// The one part of electron-builder's Windows installer MOSS replaces (packaging/windows/unpack-and-move.nsh): `extractUsing7za`,
// which unpacks the program in the temporary folder and then copies all of it. Ours is written against that text, so the build
// stops when an electron-builder update changes it: the change is read, taken over where it matters, and the digest here renewed.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

/** The part as electron-builder 26.18.0 has it: the SHA-256 of its lines, comments, blank lines and indents left out. */
export const UNPACK_PART = "66cb60cfc2eb79a608ad2f5923f38b280cbe45e02a333dcf035ed1ac437d2244";

const PART_FILE = "templates/nsis/include/extractAppPackage.nsh";

/** The lines of `!macro extractUsing7za` that do something. */
export function unpackPart(text: string): string[] | undefined {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const from = lines.findIndex((l) => /^!macro\s+extractUsing7za\b/.test(l));
  const to = from < 0 ? -1 : lines.indexOf("!macroend", from);
  return to < 0 ? undefined : lines.slice(from, to + 1).filter((l) => l !== "" && !/^[#;]/.test(l));
}

export const unpackDigest = (lines: readonly string[]): string => createHash("sha256").update(lines.join("\n")).digest("hex");

/** electron-builder's file as it is installed for the app in `appDir`. */
export function readUnpackPart(appDir: string): string {
  const builder = createRequire(join(appDir, "package.json")).resolve("electron-builder/package.json");
  const lib = createRequire(builder).resolve("app-builder-lib/package.json");
  return readFileSync(join(dirname(lib), PART_FILE), "utf8");
}

/** Why the installers can't be built with this electron-builder; undefined when its part is the one ours replaces. */
export function unpackPartProblem(text: string): string | undefined {
  const lines = unpackPart(text);
  if (lines !== undefined && unpackDigest(lines) === UNPACK_PART) return undefined;
  return `electron-builder's ${PART_FILE} ${lines === undefined ? "has no extractUsing7za any more" : "has another extractUsing7za"} than packaging/windows/unpack-and-move.nsh replaces. ` +
    `Read what changed, take over what matters there, then renew UNPACK_PART in scripts/release/windows-unpack.ts${lines === undefined ? "" : ` (now ${unpackDigest(lines)})`}.`;
}
