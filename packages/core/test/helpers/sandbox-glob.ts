// A test's reading of a `sandbox.filesystem` deny list the way the agent SDK reads it (`splitDenyPathsByGlobShape`):
// a plain entry denies that path and everything under it; an entry holding `*`, `?` or a real `[...]` class is a glob
// (`*` within a name, `**/` any folders, `?` one letter, `[...]` a class, `[[]` a literal `[`) that denies what it
// matches and everything under it. Names fold case on macOS, as Seatbelt matches them.
export function globToRegex(glob: string, fold: boolean): RegExp {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "[") {
      if (glob.startsWith("[[]", i)) { out += "\\["; i += 2; continue; }
      const end = glob.indexOf("]", i + 1);
      out += glob.slice(i, end + 1);
      i = end;
    } else if (c === "*") {
      if (glob[i + 1] === "*" && glob[i + 2] === "/") { out += "(.*/)?"; i += 2; }
      else if (glob[i + 1] === "*") { out += ".*"; i += 1; }
      else out += "[^/]*";
    } else if (c === "?") out += "[^/]";
    else out += c.replace(/[.^$+{}()|\\]/g, "\\$&");
  }
  return new RegExp(`^${out}(/.*)?$`, fold ? "i" : "");
}

const isGlob = (entry: string) => /[*?]/.test(entry) || /\[(?!\[\])/.test(entry.replace(/\[\[\]/g, ""));

/** Whether `path` is denied by `list` (`platform` decides whether names fold). */
export function deniedBy(list: readonly string[], path: string, platform: NodeJS.Platform = process.platform): boolean {
  const fold = platform === "darwin";
  const f = (s: string) => (fold ? s.toLowerCase() : s);
  return list.some((entry) => {
    if (isGlob(entry)) return globToRegex(entry, fold).test(path);
    const literal = entry.replace(/\[\[\]/g, "[");
    return f(path) === f(literal) || f(path).startsWith(`${f(literal)}/`);
  });
}

/** Whether `path` is unreadable under `denyRead` with `allowRead` (agent runtime 0.0.94): a pattern deny always denies;
 *  under the plain denies the deepest rule wins, and an allow counts only strictly inside a plain deny (every deny here
 *  is the host's own). */
export function deniedWithAllows(denyRead: readonly string[], allowRead: readonly string[] | undefined, path: string, platform: NodeJS.Platform = process.platform): boolean {
  const fold = platform === "darwin";
  const f = (s: string) => (fold ? s.toLowerCase() : s);
  const under = (p: string, r: string) => f(p) === f(r) || f(p).startsWith(`${f(r)}/`);
  if (denyRead.some((e) => isGlob(e) && globToRegex(e, fold).test(path))) return true;
  const plain = denyRead.filter((e) => !isGlob(e)).map((e) => e.replace(/\[\[\]/g, "["));
  const deepestDeny = Math.max(-1, ...plain.filter((d) => under(path, d)).map((d) => d.length));
  if (deepestDeny < 0) return false;
  const counted = (allowRead ?? []).filter((a) => !isGlob(a) && plain.some((d) => under(a, d) && f(a) !== f(d)));
  const deepestAllow = Math.max(-1, ...counted.filter((a) => under(path, a)).map((a) => a.length));
  return deepestAllow <= deepestDeny;
}
