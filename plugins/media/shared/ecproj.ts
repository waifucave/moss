// What a saved .ecproj (Motion's project file) says about itself, pure. Its top level is the editor's own: `savedBy`, `schema`, `settings`,
// `items` (a map by item id) and `next_id`; an item's `kind` is tagged by `type` (`Folder`, `Comp`, `Solid`, or `Footage` with the file's
// `path` and a `missing` flag) and may carry a `proxy` that is footage too. The flag the editor keeps on a footage item (`missing`) is
// never read here: it changes when a project is opened without its files, and a project that records footage still records it.

/** What the person and the bot are told when a project that records footage is saved over its own file: one plain sentence, the same to both. */
export const SAVE_GUARD_SENTENCE = "This project records footage, and Motion can't relink footage, so it is never saved over its own file; use Save as to write a copy at another path.";

/** Whether the project's own item list holds footage: any item whose kind is `Footage`, or that has a proxy. A text that can't be read as a
 *  project (not JSON, no item list) is taken as recording footage, since it can't be shown not to. */
export function recordsFootage(bytes: Uint8Array): boolean {
  let j: unknown;
  try {
    j = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return true;
  }
  const top = (j !== null && typeof j === "object" ? j : {}) as Record<string, unknown>;
  const list = top.items ?? (top.project !== null && typeof top.project === "object" ? (top.project as Record<string, unknown>).items : undefined);
  if (list === null || typeof list !== "object") return true;
  for (const it of Array.isArray(list) ? list : Object.values(list)) {
    if (it === null || typeof it !== "object") continue;
    const item = it as { kind?: unknown; proxy?: unknown };
    const kind = item.kind !== null && typeof item.kind === "object" ? (item.kind as { type?: unknown }).type : item.kind;
    // The editor's own form is `kind: { type: "Folder" | "Comp" | "Solid" | "Footage", … }`. An item whose kind can't be read that way (none, no
    // type, or another shape such as `{ Footage: {…} }`) can't be shown not to be footage: a project the parser doesn't fully understand is never saved in place.
    if (typeof kind !== "string" || kind.toLowerCase() === "footage") return true;
    if (item.proxy !== undefined && item.proxy !== null) return true;
  }
  return false;
}
