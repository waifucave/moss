// Windows: a write root never holds a credential name (lane PW, the fully automatic level). At that level the user's
// home is written out entry by entry (`sandboxSettingsOf`: the MOSS home sits inside it), so `~\.cargo`, `~\.config`
// and the like became roots, and srt-win refuses the whole command when a write grant would be inherited by a path it
// excludes, by name, existing or not (`~\.cargo\credentials`). So a root that holds one of the credential names is
// written out by its entries in turn, down to the name, and the name itself is never a root: an ordinary command runs,
// and every credential name stays outside every root (a write there, to an existing file or a new one, is refused by
// the grant's absence; reads are the profile grant's exclusions and the per-exec read denies, as before).
import { lstatSync, readdirSync } from "node:fs";
import { win32 } from "node:path";
import { CODING_AGENT_SIGN_INS, secretReadPlaces } from "../contracts/fence";
import { pathWithin } from "./fold";

/** The credential names under the user's home, as paths (`SECRET_READ_PLACES` on Windows, `CREDENTIAL_FILES` among
 *  them, and the coding agents' sign-in files). */
export function credentialPlaces(home: string): string[] {
  return [...secretReadPlaces("windows", home).map((p) => p.path), ...CODING_AGENT_SIGN_INS.map((rel) => win32.join(home, ...rel.split("/")))];
}

export interface CredentialRootsOptions {
  /** A folder's entries with whether each is a plain folder, file or link (tests pass a fake). */
  list?: (dir: string) => readonly { name: string; kind: "folder" | "file" | "link" | "other" }[] | undefined;
}

const realList = (dir: string): { name: string; kind: "folder" | "file" | "link" | "other" }[] | undefined => {
  try {
    return readdirSync(dir).map((name) => {
      try { const s = lstatSync(win32.join(dir, name)); return { name, kind: s.isSymbolicLink() ? "link" as const : s.isDirectory() ? "folder" as const : s.isFile() ? "file" as const : "other" as const }; } catch { return { name, kind: "other" as const }; }
    });
  } catch { return undefined; }
};

const within = (p: string, root: string) => pathWithin(p, root, "windows");

/** `roots` with every root that holds a credential name written out by its entries (down to the name; a link or an
 *  entry that can't be read is left out), and every root at or inside a credential name dropped. Roots that hold none
 *  are kept as they are. */
export function withoutCredentialHolders(roots: readonly string[], places: readonly string[], o: CredentialRootsOptions = {}): string[] {
  const list = o.list ?? realList;
  const out: string[] = [];
  const visit = (r: string, depth: number): void => {
    if (places.some((c) => within(r, c))) return; // a credential name, or inside one
    const held = places.filter((c) => within(c, r));
    if (held.length === 0) { out.push(r); return; }
    if (depth > 16) return;
    const entries = list(r);
    if (entries === undefined) return; // can't be read: not a root (fails closed: nothing granted there)
    for (const e of entries) {
      if (e.kind === "link" || e.kind === "other") continue;
      const p = win32.join(r, e.name);
      if (e.kind === "file") { if (!places.some((c) => within(p, c))) out.push(p); continue; }
      visit(p, depth + 1);
    }
  };
  for (const r of roots) visit(r, 0);
  return out;
}
