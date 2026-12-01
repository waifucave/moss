// WHICH FOLDER A COMMAND'S WRITE GRANT NAMES (lane XC's engine slice 3; the coordinator's rule): read from the paths
// of another computer the command names, never wider than they need.
//   * A path counts when written as `home/<Computer>/…` (relative to the scratch folder, where the command starts) or
//     as the absolute live folder `<scratch>/home/<Computer>/…`, quoted or not. A path behind a variable, `~`, a glob,
//     or with a `.`/`..` part is not seen: it gets no grant, and the note at the command's end says how to name it.
//   * Each path's folder is its containing folder, or the path itself when it is an existing folder (the holder says).
//   * Folders are de-duplicated by ancestry (one inside another: the outer one); at most `GRANTS_PER_COMPUTER` per
//     command and computer; with more, their common ancestor only when it is NOT that computer's home root; otherwise
//     none.
// The command text is the model's (untrusted): this only chooses what to ASK for; the holder judges the grant as the
// same command running in that folder there would be judged, and the profile only narrows.
import { pathKey } from "../fence/fold";
import type { Os } from "@waifucave/moss-protocol";

/** The most grant folders one command gets on one computer. */
export const GRANTS_PER_COMPUTER = 4;

const QUOTED_OR_BARE = /"([^"\n]*)"|'([^'\n]*)'|([^\s"'`;&|<>()]+)/g;

/** Every path of another computer `command` names, as tree paths (`home/<Computer>/…`), by computer; the computers'
 *  names matched as the volume here compares them, and given back in the tree's spelling. */
export function namedPaths(command: string, o: { computers: readonly string[]; scratch: string; os: Os }): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const fold = (s: string) => (o.os === "linux" ? s : s.toLowerCase());
  const byFold = new Map(o.computers.map((c) => [fold(c), c]));
  const scratchKey = pathKey(o.scratch, o.os);
  for (const m of command.matchAll(QUOTED_OR_BARE)) {
    let token = m[1] ?? m[2] ?? m[3] ?? "";
    // `--out=home/Studio/x`, `of=home/…`: the value after an `=`.
    const eq = token.lastIndexOf("=");
    if (m[3] !== undefined && eq >= 0) token = token.slice(eq + 1);
    if (token.includes("$") || token.includes("`") || /[*?[\]{}]/.test(token)) continue;
    const segs = token.replace(/\\/g, "/").split("/").filter((s) => s !== "");
    if (segs.some((s) => s === "." || s === "..")) continue;
    let rel: string | undefined;
    if (token.startsWith("home/")) rel = token;
    else if (token.startsWith("/") || /^[A-Za-z]:[\\/]/.test(token)) {
      // Under this session's live folder, compared as the volume here compares names; the rest kept as written (the
      // other computer's disk may tell case apart).
      if (pathKey(token, o.os).startsWith(`${scratchKey}/home/`)) {
        const skip = o.scratch.replace(/\\/g, "/").split("/").filter((s) => s !== "").length + 1;
        rel = `home/${segs.slice(skip).join("/")}`;
      }
    }
    if (rel === undefined) continue;
    const parts = rel.replace(/\/+$/, "").split("/");
    if (parts.length < 2 || parts.some((p) => p === "" || p === "." || p === "..")) continue;
    const computer = byFold.get(fold(parts[1]!));
    if (computer === undefined) continue;
    const tree = ["home", computer, ...parts.slice(2)].join("/");
    const list = out.get(computer) ?? [];
    if (!list.includes(tree)) list.push(tree);
    out.set(computer, list);
  }
  return out;
}

/** The folders to ask grants for on one computer, from the tree paths a command names; `isFolder` asks the holder
 *  whether a path is an existing folder. Empty: no grant. */
export async function grantFolders(computer: string, paths: readonly string[], isFolder: (treePath: string) => Promise<boolean>): Promise<string[]> {
  const root = `home/${computer}`;
  const folders: string[] = [];
  for (const p of paths) {
    let f: string;
    if (p === root) f = root;
    else {
      let folder = false;
      try { folder = await isFolder(p); } catch { folder = false; }
      f = folder ? p : p.slice(0, p.lastIndexOf("/"));
    }
    folders.push(f);
  }
  const within = (a: string, b: string) => a === b || a.startsWith(`${b}/`);
  const outer = [...new Set(folders)].filter((f, _i, all) => !all.some((g) => g !== f && within(f, g)));
  if (outer.includes(root)) return [];
  if (outer.length <= GRANTS_PER_COMPUTER) return outer.sort();
  // More than a command should need: their common ancestor, never the computer's whole home.
  const split = outer.map((f) => f.split("/"));
  const common: string[] = [];
  for (let i = 0; ; i++) {
    const seg = split[0]![i];
    if (seg === undefined || split.some((s) => s[i] !== seg)) break;
    common.push(seg);
  }
  const ancestor = common.join("/");
  return ancestor.length > root.length && within(ancestor, root) ? [ancestor] : [];
}
