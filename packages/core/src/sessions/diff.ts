// A coding session's or an agent's changes in its folder, for the diff panel (`session.diff`): its branch against the one it
// left, or another comparison the panel picks (`work/repo.ts`), per file with its hunks, untracked files as added. Read only: git runs with no optional locks (it never writes
// the index), no fsmonitor, no external diff and no textconv driver, and with the user's global and system config and
// their attributes file out of the picture (`GIT_CONFIG_GLOBAL=/dev/null`, `GIT_CONFIG_NOSYSTEM=1`,
// `core.attributesFile=/dev/null`), except how they have line ends (`lineEnds`, work/git.ts). A symlink is shown as its target's path, never followed, and an untracked file is
// opened with O_NOFOLLOW. Bounded: at most DIFF_FILES_MAX files, DIFF_FILE_MAX_LINES lines and DIFF_FILE_MAX_BYTES of
// text a file, DIFF_TOTAL_MAX_BYTES in all; what a bound cuts is listed without its lines and said in the notice.
//
// Known residual: the repository's own `filter.<name>.clean` (its `.git/config` with a `.gitattributes` naming it) still
// runs when git compares a changed file with HEAD. The fence keeps an agent from writing `.git/config`; a folder the user
// cloned with such a filter runs it here as it would in their own `git diff`.
import { closeSync, constants, fstatSync, lstatSync, openSync, readlinkSync, readSync } from "node:fs";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { DIFF_LINES_MAX, type SessionDiff, type SessionDiffFile } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import { convertsLineEnds, readGit as git } from "./work/git";
import { comparisonOf, repoOf, whyNoRepo, TARGETS, WORKING_TREE, type Comparison, type Repo } from "./work/repo";

export const DIFF_FILES_MAX = 300;
export const DIFF_FILE_MAX_LINES = 2_000;
export const DIFF_FILE_MAX_BYTES = 256 * 1024;
export const DIFF_TOTAL_MAX_BYTES = 2 * 1024 * 1024;
/** The most of git's patch output read; past it every file is listed without its lines. */
const PATCH_MAX_BYTES = 32 * 1024 * 1024;
/** The largest file `folderDiffLines` reads lines of. */
const LINES_FILE_MAX_BYTES = 8 * 1024 * 1024;

type Hunk = NonNullable<SessionDiffFile["hunks"]>[number];

/** `--numstat -z`: each file's counts (`-` for a binary one), and a rename's old path. */
function parseNumstat(out: string): { path: string; from?: string; added: number; removed: number; binary: boolean }[] {
  const parts = out.split("\0");
  const rows: { path: string; from?: string; added: number; removed: number; binary: boolean }[] = [];
  for (let i = 0; i < parts.length; i++) {
    const head = parts[i]!;
    if (head === "") continue;
    const m = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(head);
    if (!m) continue;
    const binary = m[1] === "-" || m[2] === "-";
    const counts = { added: binary ? 0 : Number(m[1]), removed: binary ? 0 : Number(m[2]), binary };
    if (m[3] === "") {
      // A rename: the old path and the new one follow as their own fields.
      const from = parts[++i] ?? "";
      const to = parts[++i] ?? "";
      rows.push({ path: to, from, ...counts });
    } else rows.push({ path: m[3]!, ...counts });
  }
  return rows;
}

/** One file of the patch: whether it's new, deleted or a rename, binary, and its hunks. */
interface Section { status: SessionDiffFile["status"] | undefined; binary: boolean; hunks: Hunk[]; bytes: number; lines: number }

/** A name in the patch's headings: in quotes, with git's escapes, where it holds a quote, a backslash or a control character. */
function unquoted(name: string): string {
  if (!name.startsWith('"')) return name;
  const as: Record<string, string> = { a: "\x07", b: "\b", t: "\t", n: "\n", v: "\v", f: "\f", r: "\r", '"': '"', "\\": "\\" };
  return name.slice(1, -1).replace(/\\(?:([0-7]{3})|(.))/g, (_all, octal: string | undefined, c: string) => (octal === undefined ? as[c] ?? c : String.fromCharCode(Number.parseInt(octal, 8))));
}

/** The file a heading `diff --git a/<name> b/<name>` is about; undefined where the two differ: a rename's own lines say its new name. */
function headed(line: string): string | undefined {
  const both = line.slice("diff --git ".length), half = (both.length - 1) / 2;
  const [a, b] = [unquoted(both.slice(0, half)).slice(2), unquoted(both.slice(half + 1)).slice(2)];
  return a === b ? a : undefined;
}

/** The patch's files by their names, never by their places: a file that became a link has two headings there and one line of counts, and one
 *  with a conflict the other way round. */
function parsePatch(out: string): Map<string, Section> {
  const sections = new Map<string, Section>();
  let cur: Section | undefined;
  let hunk: Hunk | undefined;
  let again = false;
  let oldNo = 0;
  let newNo = 0;
  for (const line of out.split("\n")) {
    if (line.startsWith("diff --git ")) {
      const path = headed(line), had = path === undefined ? undefined : sections.get(path);
      // Away and new again under the same name, as another kind of file: one change.
      cur = had ?? { status: undefined, binary: false, hunks: [], bytes: 0, lines: 0 };
      again = had !== undefined;
      if (path !== undefined) sections.set(path, cur);
      hunk = undefined;
      continue;
    }
    if (cur === undefined) continue;
    if (hunk === undefined) {
      if (line.startsWith("new file mode")) cur.status = again ? "modified" : "added";
      else if (line.startsWith("deleted file mode")) cur.status = again ? "modified" : "deleted";
      else if (line.startsWith("rename from ")) cur.status = "renamed";
      else if (line.startsWith("rename to ")) sections.set(unquoted(line.slice("rename to ".length)), cur);
      else if (line.startsWith("Binary files ") || line === "GIT binary patch") cur.binary = true;
    }
    const at = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (at) {
      oldNo = Number(at[1]);
      newNo = Number(at[2]);
      hunk = { header: line.slice(0, 2_000), lines: [] };
      cur.hunks.push(hunk);
      continue;
    }
    if (hunk === undefined || line.startsWith("\\")) continue;
    const mark = line[0];
    const text = line.slice(1);
    if (mark === " ") hunk.lines.push({ kind: "context", old: oldNo++, new: newNo++, text });
    else if (mark === "+") hunk.lines.push({ kind: "add", new: newNo++, text });
    else if (mark === "-") hunk.lines.push({ kind: "del", old: oldNo++, text });
    else continue;
    cur.bytes += line.length + 1;
    cur.lines++;
  }
  return sections;
}

/** A file of the folder as git would keep it, where it converts line ends (`convertsLineEnds`): its lines read as git's own do. */
const asKept = (text: string, converts: boolean): string => (converts ? text.replaceAll("\r\n", "\n") : text);

/** A regular file's bytes, up to `max`; undefined for anything else. */
function readPlainFile(full: string, max: number): Buffer | "too large" | undefined {
  let fd: number | undefined;
  try {
    // O_NOFOLLOW: a file swapped for a link after the lstat is refused, not followed (O_NONBLOCK: one swapped for a
    // FIFO doesn't hold the open). What was opened is checked again: a regular file, within the bound.
    fd = openSync(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const opened = fstatSync(fd);
    if (!opened.isFile()) return undefined;
    if (opened.size > max) return "too large";
    const buf = Buffer.alloc(opened.size);
    let read = 0;
    while (read < buf.length) {
      const n = readSync(fd, buf, read, buf.length - read, read);
      if (n <= 0) break;
      read += n;
    }
    return buf.subarray(0, read);
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** An untracked file, as added: its lines (a symlink: its target's path), or binary, or too large. */
function untrackedFile(dir: string, path: string, converts: boolean): { file: SessionDiffFile; bytes: number } {
  const full = join(dir, path);
  let st;
  try {
    st = lstatSync(full);
  } catch {
    return { file: { path, status: "added", added: 0, removed: 0 }, bytes: 0 };
  }
  let text: string;
  if (st.isSymbolicLink()) {
    try { text = readlinkSync(full); } catch { text = ""; }
  } else if (!st.isFile()) {
    return { file: { path, status: "added", added: 0, removed: 0 }, bytes: 0 };
  } else if (st.size > DIFF_FILE_MAX_BYTES) {
    return { file: { path, status: "added", added: 0, removed: 0, tooLarge: true }, bytes: 0 };
  } else {
    const buf = readPlainFile(full, DIFF_FILE_MAX_BYTES);
    if (buf === undefined) return { file: { path, status: "added", added: 0, removed: 0 }, bytes: 0 };
    if (buf === "too large") return { file: { path, status: "added", added: 0, removed: 0, tooLarge: true }, bytes: 0 };
    if (buf.subarray(0, 8_000).includes(0)) return { file: { path, status: "added", added: 0, removed: 0, binary: true }, bytes: 0 };
    text = asKept(buf.toString("utf8"), converts);
  }
  const lines = text.length === 0 ? [] : text.replace(/\n$/, "").split("\n");
  if (lines.length > DIFF_FILE_MAX_LINES) return { file: { path, status: "added", added: lines.length, removed: 0, tooLarge: true }, bytes: 0 };
  const hunks: Hunk[] = lines.length === 0 ? [] : [{ header: `@@ -0,0 +1,${lines.length} @@`, lines: lines.map((t, i) => ({ kind: "add" as const, new: i + 1, text: t })) }];
  return { file: { path, status: "added", added: lines.length, removed: 0, ...(hunks.length > 0 ? { hunks } : {}) }, bytes: text.length };
}

/** What says these are the changes the person looked at: another edit of the file makes another mark. A file listed without
 *  its lines goes by its counts and, as it lies in the folder, its size and time. */
async function markOf(dir: string, file: SessionDiffFile): Promise<string> {
  let extra = "";
  if (file.hunks === undefined) {
    try { const st = await lstat(join(dir, file.path)); extra = `${st.size}:${st.mtimeMs}`; } catch { /* deleted: its counts say it */ }
  }
  return Bun.hash(JSON.stringify([file.status, file.from, file.added, file.removed, file.hunks?.map((h) => [h.header, h.lines.map((l) => [l.kind, l.text])]), extra])).toString(36);
}

const diffOf = (c: Comparison): string[] => ["diff", c.from, ...(c.to === undefined ? [] : [c.to])];
const untrackedIn = async (dir: string, c: Comparison, spec = "."): Promise<string[]> =>
  c.to !== undefined ? [] : ((await git(dir, ["ls-files", "--others", "--exclude-standard", "-z", "--", spec]))?.out.split("\0").filter((p) => p !== "") ?? []);

/** Get the counts and the patch from the same scan of the working tree. With -z Git
 *  separates them by an empty field (a rename has two nonempty names). A combined
 *  answer over the limit still gets the full, separate budgets for each part. */
async function changesIn(dir: string, args: string[], paths: string[]) {
  if (!paths.length) return { rows: [], sections: new Map<string, Section>() };
  const both = await git(dir, [...args, "--numstat", "-z", "--patch", "--unified=3", "--", ...paths], PATCH_MAX_BYTES);
  if (both && !both.cut) {
    if (!both.out) return { rows: [], sections: new Map<string, Section>() };
    const split = both.out.indexOf("\0\0");
    if (split >= 0) return { rows: parseNumstat(both.out.slice(0, split)), sections: parsePatch(both.out.slice(split + 2)) };
  }
  const counts = await git(dir, [...args, "--numstat", "-z", "--", ...paths]);
  if (!counts) return undefined;
  const rows = parseNumstat(counts.out);
  const patch = rows.length === 0 ? undefined : await git(dir, [...args, "--unified=3", "--", ...paths], PATCH_MAX_BYTES);
  return { rows, sections: patch === undefined || patch.cut ? undefined : parsePatch(patch.out) };
}

/** What the changes panel opens with, as counts, and how many of the files hold something not committed. */
export async function folderCounts(dir: string, repo: Repo): Promise<{ base: string; added: number; removed: number; files: number; uncommitted: number } | undefined> {
  const c = await comparisonOf(dir, repo);
  if (c === undefined) return undefined;
  const [numstat, untracked] = await Promise.all([
    git(dir, [...diffOf(c), "-M", "--relative", "--no-ext-diff", "--no-textconv", "--no-color", "--numstat", "-z", "--", "."]),
    untrackedIn(dir, c),
  ]);
  if (numstat === undefined) return undefined;
  const rows = parseNumstat(numstat.out);
  let added = rows.reduce((n, r) => n + r.added, 0);
  for (const path of untracked.slice(0, DIFF_FILES_MAX)) added += untrackedFile(dir, path, false).file.added;
  let uncommitted = rows.length;
  if (repo.head !== undefined && c.from !== repo.head) {
    uncommitted = (await git(dir, ["diff", "HEAD", "--relative", "--no-renames", "--no-ext-diff", "--no-textconv", "--name-only", "-z", "--", "."]))?.out.split("\0").filter((p) => p !== "").length ?? 0;
  }
  return { base: c.base, added, removed: rows.reduce((n, r) => n + r.removed, 0), files: rows.length + untracked.length, uncommitted: uncommitted + untracked.length };
}

/** Lines `from` to `to` of one changed file as the comparison's new side has it, and how many it has. */
export async function folderDiffLines(dir: string, o: { path: string; base?: string; target?: string; from: number; to: number }, allowed?: (path: string) => Promise<boolean>): Promise<{ lines: string[]; total: number }> {
  const gone = () => new ContractError("not_found", "That file isn't among these changes now. Open the changes again.");
  if (o.path.startsWith("/") || o.path.includes("\0") || o.path.split("/").some((p) => p === ".." || p === ".")) throw gone();
  const repo = await repoOf(dir);
  const c = repo === undefined ? undefined : await comparisonOf(dir, repo, o);
  if (c === undefined || (allowed && !await allowed(o.path))) throw gone();
  // Only a file the comparison lists: this is no way to read the rest of the folder.
  const spec = `:(literal)${o.path}`;
  const changed = (await git(dir, [...diffOf(c), "--relative", "--no-renames", "--no-ext-diff", "--no-textconv", "--name-only", "-z", "--", spec]))?.out.split("\0") ?? [];
  if (!changed.includes(o.path) && !(await untrackedIn(dir, c, spec)).includes(o.path)) throw gone();
  let text: string;
  if (c.to !== undefined) {
    const shown = await git(dir, ["show", "--no-textconv", "--no-ext-diff", `${c.to}:./${o.path}`], LINES_FILE_MAX_BYTES);
    if (shown === undefined || shown.cut) throw new ContractError("refused", "That file is too large to unfold here.");
    text = shown.out;
  } else {
    const buf = readPlainFile(join(dir, o.path), LINES_FILE_MAX_BYTES);
    if (buf === undefined) throw gone();
    if (buf === "too large") throw new ContractError("refused", "That file is too large to unfold here.");
    text = asKept(buf.toString("utf8"), await convertsLineEnds(dir));
  }
  const all = text === "" ? [] : text.replace(/\n$/, "").split("\n");
  return { lines: all.slice(o.from - 1, Math.min(o.to, o.from - 1 + DIFF_LINES_MAX)).map((l) => l.slice(0, 100_000)), total: all.length };
}

/** The changes in `dir`, a folder on this computer: the comparison `asked` names, or the default one. */
export async function folderDiff(dir: string, allowed?: (path: string) => Promise<boolean>, asked: { base?: string; target?: string } = {}): Promise<SessionDiff> {
  const empty = (notice: string, base = ""): SessionDiff => ({ base, target: WORKING_TREE, targets: [], files: [], notice });
  const repo = await repoOf(dir);
  if (repo === undefined) return empty(await whyNoRepo(dir) ?? "This folder isn't a git repository, so there are no changes to compare.");
  const c = await comparisonOf(dir, repo, asked);
  if (c === undefined) return folderDiff(dir, allowed).then((d) => ({ ...d, notice: [`${asked.base ?? asked.target} isn't there to compare with now, so this is the usual comparison.`, d.notice].filter(Boolean).join(" ") }));
  const label = c.base;
  // (The form said outright, whatever the repository's own config has: the patch is read by it.)
  const diffArgs = [...diffOf(c), "-M", "--relative", "--no-ext-diff", "--no-textconv", "--no-color", "--submodule=short", "--src-prefix=a/", "--dst-prefix=b/"];
  // A phone can ask for the session, never a pathspec. Compare only approved literal paths.
  // This keeps a denied file out of rename detection and out of the patch itself.
  const paths: string[] = allowed ? [] : ["."];
  let limited = false;
  if (allowed) {
    const names = await git(dir, [...diffOf(c), "--relative", "--no-renames", "--no-ext-diff", "--no-textconv", "--name-only", "-z", "--", "."]);
    if (!names || names.cut) return empty("The list of changes couldn't be read.", label);
    for (const name of names.out.split("\0")) {
      if (!name) continue;
      if (paths.length >= DIFF_FILES_MAX) { limited = true; break; }
      if (await allowed(name)) paths.push(":(literal)" + name);
    }
  }
  const [changes, untracked] = await Promise.all([changesIn(dir, diffArgs, paths), untrackedIn(dir, c)]);
  if (changes === undefined) return empty("git couldn't read this folder's changes.", label);
  const { rows, sections } = changes;
  const totalFiles = allowed ? 0 : rows.length + untracked.length;
  const cuts: string[] = [];
  if (rows.length > 0 && sections === undefined) cuts.push("the changes are too large to read whole, so no file's lines are shown");
  const files: SessionDiffFile[] = [];
  let total = 0;
  let pastTotal = 0;
  let pastFile = 0;
  for (const row of rows) {
    if (files.length >= DIFF_FILES_MAX) break;
    if (allowed && (!await allowed(row.path) || (row.from !== undefined && !await allowed(row.from)))) continue;
    const sec = sections?.get(row.path);
    const status: SessionDiffFile["status"] = row.from !== undefined && row.from !== row.path ? "renamed" : (sec?.status ?? "modified");
    const file: SessionDiffFile = { path: row.path, status, ...(row.from !== undefined && row.from !== row.path ? { from: row.from } : {}), added: row.added, removed: row.removed };
    if (row.binary || sec?.binary) file.binary = true;
    else if (sec !== undefined) {
      if (sec.lines > DIFF_FILE_MAX_LINES || sec.bytes > DIFF_FILE_MAX_BYTES) { file.tooLarge = true; pastFile++; }
      else if (total + sec.bytes > DIFF_TOTAL_MAX_BYTES) { file.tooLarge = true; pastTotal++; }
      else if (sec.hunks.length > 0) { file.hunks = sec.hunks; total += sec.bytes; }
    } else file.tooLarge = true;
    files.push(file);
  }
  const converts = untracked.length > 0 && await convertsLineEnds(dir);
  for (const path of untracked) {
    if (files.length >= DIFF_FILES_MAX) break;
    if (allowed && !await allowed(path)) continue;
    const { file, bytes } = untrackedFile(dir, path, converts);
    if (allowed && !await allowed(path)) continue;
    if (file.tooLarge) pastFile++;
    else if (file.hunks !== undefined && total + bytes > DIFF_TOTAL_MAX_BYTES) { delete file.hunks; file.tooLarge = true; pastTotal++; }
    else total += bytes;
    files.push(file);
  }
  if (allowed && (limited || files.length === DIFF_FILES_MAX)) cuts.push("showing up to " + DIFF_FILES_MAX + " changed files");
  if (totalFiles > files.length) cuts.push(`showing the first ${files.length} of ${totalFiles} changed files`);
  if (pastFile > 0) cuts.push(`${pastFile} ${pastFile === 1 ? "file is" : "files are"} too big to show here (over ${DIFF_FILE_MAX_LINES} lines or ${DIFF_FILE_MAX_BYTES / 1024} KB)`);
  if (pastTotal > 0) cuts.push(`${pastTotal} more ${pastTotal === 1 ? "file is" : "files are"} listed without lines (the changes shown reached ${DIFF_TOTAL_MAX_BYTES / (1024 * 1024)} MB)`);
  const notice = cuts.length === 0 ? undefined : `${cuts.join("; ")}.`.replace(/^./, (c) => c.toUpperCase());
  for (const file of files) file.mark = await markOf(dir, file);
  return { base: label, bases: c.bases, target: c.target, targets: repo.head === undefined ? [WORKING_TREE] : [...TARGETS], files, ...(notice === undefined ? {} : { notice }) };
}
