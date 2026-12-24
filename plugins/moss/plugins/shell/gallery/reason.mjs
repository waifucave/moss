// Why a gallery's shooting ended red, in one line: ci.ts prints thousands of lines of pictures after the reason, so it says it once more at the very end.
/** What shoot.mjs prints on its error stream before its problems, one a line (a further line of the same problem is indented). */
export const PROBLEMS = "gallery problems:";

/** The reason in `errors`, all that the shooting said on its error stream: its problems, or the last it said when it ended before it could name them. */
export function reasonOf(errors, most = 1500) {
  const lines = errors.split(/\r?\n/).filter((l) => l.trim() !== "");
  const at = lines.findLastIndex((l) => l.startsWith(PROBLEMS));
  const said = at === -1 ? lines.slice(-3).map((l) => l.trim()) : lines.slice(at + 1).filter((l) => !/^\s/.test(l));
  const one = said.join(" | ");
  return one === "" ? "it ended with no word of its own" : one.length > most ? `${one.slice(0, most)} (cut)` : one;
}
