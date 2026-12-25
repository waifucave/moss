// WHICH FOLDER A COMMAND'S WRITE GRANT NAMES (lane XC's engine slice 3; the coordinator's rule): read from the paths
// of another computer the command names, never wider than they need.
//   * A path counts when written as `home/<Computer>/…` (relative to the scratch folder, where the command starts) or
//     as the absolute live folder `<scratch>/home/<Computer>/…`, quoted or not. A path behind a variable, `~`, a glob,
//     or with a `.`/`..` part is not seen: it gets no grant, and the note at the command's end says how to name it.
//   * A relative path resolves against where the command's LEADING literal `cd`s (or `pushd`s, joined by `&&`, `;` or
//     a newline) leave it; a `cd` anywhere else, or one it can't read, means no grant for the whole command.
//   * Each path's folder is its containing folder, or the path itself when it is an existing folder (the holder says).
//   * Folders are de-duplicated by ancestry (one inside another: the outer one); at most `GRANTS_PER_COMPUTER` per
//     command and computer; with more, their common ancestor only when it is NOT that computer's home root; otherwise
//     none.
// The command text is the model's (untrusted): this only chooses what to ASK for; the holder judges the grant as the
// same command running in that folder there would be judged, and the profile only narrows.
import { pathKey } from "../fence/fold";
import type { Os } from "@waifucave/moss-protocol";
import { parseLeadingCd } from "../tree/leading-cd";

/** The most grant folders one command gets on one computer. */
export const GRANTS_PER_COMPUTER = 4;

const QUOTED_OR_BARE = /"([^"\n]*)"|'([^'\n]*)'|([^\s"'`;&|<>()]+)/g;

/** `pushd` at the head of what is left reads as `cd` (the one reading of a leading `cd` is `tree/leading-cd.ts`'s, which
 *  routes a call; here a `pushd` moves the base the same way). */
const PUSHD = /^(\s*)pushd(?=\s)/;
/** A folder that opens with a quote, the word's own quotes: how a quoted one is told from a bare one. */
const QUOTED_START = /^\s*(?:cd|pushd)\s+(["'])/;
/** A `cd`, `pushd` or `popd` anywhere as a command word: what's left after the leading ones never has one. */
const ANY_CD = /(^|[\s;&|(){}`])(?:cd|pushd|popd)(?=$|[\s;&|()])/;

const isAbsolute = (p: string) => p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p);

/** The folder a command's relative paths resolve against, after its LEADING literal `cd`s (the coordinator's rule: bots
 *  write `cd <dir> && <command>` all the time), and what's left of the command; undefined when a `cd` is anywhere this
 *  can't follow (behind a variable, `~`, a glob or `..`; inside a subshell or a condition; after anything else): no
 *  grant then, as for a path it can't see. */
export function leadingCdBase(command: string, start: string): { base: string; rest: string } | undefined {
  let base = start.replace(/\\/g, "/").replace(/\/+$/, "");
  let rest = command;
  for (;;) {
    const m = parseLeadingCd(rest.replace(PUSHD, "$1cd"));
    if (m === null) break;
    const arg = m.folder;
    const quoted = QUOTED_START.test(rest);
    // An empty quoted folder, a quote or a shell character left in a bare one, `-`, `~`, a variable, a glob, a `\`: not followed.
    if (arg === "" || (quoted ? arg === '""' || arg === "''" : /["'`<>()]/.test(arg)) || arg.startsWith("-") || arg.startsWith("~") || /[$`*?[\]{}\\]/.test(arg)) return undefined;
    const segs = arg.split("/");
    if (segs.some((s) => s === "..")) return undefined;
    const kept = segs.filter((s) => s !== "" && s !== ".");
    base = isAbsolute(arg) ? (arg.startsWith("/") ? `/${kept.join("/")}` : kept.join("/")) : [base, ...kept].join("/");
    // Nothing after the folder (no `&&`, `;` or line end): the command is only the `cd`.
    if (m.separator === undefined) { rest = ""; break; }
    rest = m.rest ?? "";
  }
  if (ANY_CD.test(rest)) return undefined;
  return { base, rest };
}

/** Whether `command` may look into the session's `home/` (its live folders): it starts inside one, or its text has the folder as a path's first part or by its full
 *  path. Wide on purpose: a command read wrongly as one gets a mount it doesn't use. */
export function touchesLiveFolders(command: string, cwd: string, scratches: readonly string[]): boolean {
  for (const s of scratches.map((x) => x.replace(/\/+$/, ""))) if (cwd === `${s}/home` || cwd.startsWith(`${s}/home/`) || command.includes(`${s}/home`)) return true;
  return /(?:^|[\s"'`=:(<>|&;,]|\$\{?PWD\}?\/)(?:\.\/)*home(?:$|[\s/"'`)<>|&;*])/.test(command);
}

/** Every path of another computer `command` names, as tree paths (`home/<Computer>/…`), by computer; the computers'
 *  names matched as the volume here compares them, and given back in the tree's spelling. A relative path resolves
 *  against the scratch folder, where the command starts, or the folder its leading literal `cd`s move it to. */
export function namedPaths(command: string, o: { computers: readonly string[]; scratch: string; os: Os }): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const fold = (s: string) => (o.os === "linux" ? s : s.toLowerCase());
  const byFold = new Map(o.computers.map((c) => [fold(c), c]));
  const scratchKey = pathKey(o.scratch, o.os);
  const at = leadingCdBase(command, o.scratch);
  if (at === undefined) return out;
  const moved = at.base !== o.scratch.replace(/\\/g, "/").replace(/\/+$/, "");
  // The folder a leading `cd` moved the command into, when it is in a live folder: granted itself (as a folder, never
  // its parent), so `cd home/Studio/proj && ./build.sh` may write where it runs. Marked by a trailing `/`.
  const tokens: { token: string; folder: boolean; bare: boolean }[] = moved ? [{ token: at.base, folder: true, bare: false }] : [];
  for (const m of at.rest.matchAll(QUOTED_OR_BARE)) tokens.push({ token: m[1] ?? m[2] ?? m[3] ?? "", folder: false, bare: m[3] !== undefined });
  for (const t of tokens) {
    let token = t.token;
    // `--out=home/Studio/x`, `of=home/…`: the value after an `=`.
    const eq = token.lastIndexOf("=");
    if (t.bare && eq >= 0) token = token.slice(eq + 1);
    if (token === "" || (t.bare && token.startsWith("-"))) continue;
    // `./x` is `x`.
    while (token.startsWith("./")) token = token.slice(2);
    if (token === "" || token === ".") continue;
    if (token.includes("$") || token.includes("`") || /[*?[\]{}]/.test(token)) continue;
    let segs = token.replace(/\\/g, "/").split("/").filter((s) => s !== "");
    if (segs.some((s) => s === "." || s === "..")) continue;
    // Relative to where a leading `cd` moved the command: read as the absolute path it stands for.
    if (moved && !isAbsolute(token)) {
      token = `${at.base}/${segs.join("/")}`;
      segs = token.split("/").filter((s) => s !== "");
    }
    let rel: string | undefined;
    if (token.startsWith("home/")) rel = token;
    else if (isAbsolute(token)) {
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
    // A `cd` to a computer's whole home is never a grant of it (the root is never granted).
    if (t.folder && parts.length === 2) continue;
    const tree = ["home", computer, ...parts.slice(2)].join("/") + (t.folder && parts.length > 2 ? "/" : "");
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
    // The folder a leading `cd` moved the command into (`namedPaths`' trailing `/`): itself.
    else if (p.endsWith("/")) f = p.slice(0, -1);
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
