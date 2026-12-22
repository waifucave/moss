// The set a bundle holds against the set an engine copy placed (the release-shaped row's compare): each entry of the app's daemon/ folder is a
// file, or a folder (a signed app, "MOSS Screen.app") whose files are compared by relative path and bytes and whose links by their target.
import { lstatSync, readFileSync, readdirSync, readlinkSync } from "node:fs";
import { join } from "node:path";

/** How one entry differs between two places, as the relative path of the first difference and what it is; undefined when it is the same. */
export function entryDifference(a: string, b: string, rel = ""): string | undefined {
  const name = rel === "" ? "" : `${rel}`;
  let sa, sb;
  try { sa = lstatSync(a); } catch { return `${name || "the entry"} is missing from the first`; }
  try { sb = lstatSync(b); } catch { return `${name || "the entry"} is missing from the second`; }
  if (sa.isSymbolicLink() || sb.isSymbolicLink()) {
    if (!(sa.isSymbolicLink() && sb.isSymbolicLink())) return `${name} is a link in one place only`;
    return readlinkSync(a) === readlinkSync(b) ? undefined : `${name} is a link to another target`;
  }
  if (sa.isDirectory() || sb.isDirectory()) {
    if (!(sa.isDirectory() && sb.isDirectory())) return `${name} is a folder in one place only`;
    const names = [...new Set([...readdirSync(a), ...readdirSync(b)])].sort();
    for (const n of names) {
      const d = entryDifference(join(a, n), join(b, n), name === "" ? n : `${name}/${n}`);
      if (d !== undefined) return d;
    }
    return undefined;
  }
  return readFileSync(a).equals(readFileSync(b)) ? undefined : `${name} differs`;
}
