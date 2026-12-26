// The files an editor build loads, read from its `index.html`: module scripts, stylesheets and module preloads, in document
// order, as paths relative to the build's top (`./` taken off). The host half reads the page as text from the editor's own
// build in the plugin's own folder (the engine serves no HTML as a page) and hands this list to the panel, which loads each from the build's base.

export interface EntryFiles { scripts: string[]; styles: string[]; preloads: string[] }

const attrs = (tag: string): Map<string, string> => {
  const out = new Map<string, string>();
  for (const m of tag.matchAll(/([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
    const name = m[1]!.toLowerCase();
    if (name === "script" || name === "link") continue;
    if (!out.has(name)) out.set(name, m[2] ?? m[3] ?? m[4] ?? "");
  }
  return out;
};

/** A path inside the build: relative, no `..`, no scheme, no backslash; `./` taken off. Undefined when it is not one. */
export function insidePath(href: string): string | undefined {
  const p = href.trim().replace(/^(\.\/)+/, "");
  if (p === "" || p.startsWith("/") || p.includes("\\") || p.includes("%") || /^[a-z][a-z0-9+.-]*:/i.test(p) || p.startsWith("//")) return undefined;
  const clean = p.split(/[?#]/)[0]!;
  if (clean === "" || clean.split("/").some((s) => s === ".." || s === "." || s === "")) return undefined;
  return clean;
}

export function entryFiles(indexHtml: string): EntryFiles {
  const out: EntryFiles = { scripts: [], styles: [], preloads: [] };
  const refuse = (href: string): never => { throw new Error(`The editor's page names ${href.slice(0, 80)}, which is not a path inside the editor.`); };
  for (const m of indexHtml.matchAll(/<(script|link)\b[^>]*>/gi)) {
    const tag = m[0];
    const a = attrs(tag);
    if (m[1]!.toLowerCase() === "script") {
      if (a.get("type")?.toLowerCase() !== "module" || !a.has("src")) continue;
      out.scripts.push(insidePath(a.get("src")!) ?? refuse(a.get("src")!));
    } else {
      const rels = (a.get("rel") ?? "").toLowerCase().split(/\s+/);
      const href = a.get("href");
      if (href === undefined) continue;
      if (rels.includes("stylesheet")) out.styles.push(insidePath(href) ?? refuse(href));
      else if (rels.includes("modulepreload")) out.preloads.push(insidePath(href) ?? refuse(href));
    }
  }
  return out;
}
