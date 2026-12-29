// Which entries a filter keeps: a match on the name, plus every folder on the way to a match, among
// the folders already listed. Case, accents and the way a Mac spells a name do not matter.
import { plainWords } from "@waifucave/moss-plugin-sdk/plain";
import type { FileEntry } from "./types";

export function visiblePaths(root: string, listing: Readonly<Record<string, readonly FileEntry[]>>, filter: string): Set<string> | undefined {
  const query = plainWords(filter).trim();
  if (query.length === 0 || query.startsWith("?")) return undefined;
  const keep = new Set<string>();
  // Each folder once: a listing that loops back on itself (a link to a folder above) ends here.
  const seen = new Set<string>();
  const walk = (folder: string): boolean => {
    if (seen.has(folder)) return false;
    seen.add(folder);
    let any = false;
    for (const entry of listing[folder] ?? []) {
      const hit = plainWords(entry.name).includes(query);
      const below = entry.type === "dir" ? walk(entry.path) : false;
      if (hit || below) {
        keep.add(entry.path);
        any = true;
      }
    }
    return any;
  };
  walk(root);
  return keep;
}
