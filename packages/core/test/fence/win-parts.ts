// Which part of the Windows fence's end-to-end rows runs on which runner. windows-fence.yml starts one runner for every part, each with a
// sandbox of its own; this file is the one place that says which rows a part has. A row belongs to exactly one part: a file's rows go, in
// their order, to the part of the last slice that began at or before them (`from` is how a slice's first row's name starts). Rows that need
// what an earlier row left stay in one slice, so a slice begins only at a row that sets up all it needs.
//
// The files ask `partRows(<file>)` for their `test`: it registers this part's rows (MOSS_WIN_FENCE_PART; every row when it isn't set) and
// prints how many. `bun win-parts.ts list <part>` gives the part's files with the number of rows each must run, read from the files' own
// text, and the scripts that start a part fail it when a file ran fewer (scripts/ci/windows-fence/lib.ps1 `Assert-PartRows`), so a part that
// runs nothing, or loses a row, is red. scripts/ci/windows-fence/parts.test.ts holds the parts to every row, once, and to the workflow's own list.
import { beforeAll, test as bunTest } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** One file of rows. `marker` is the word its exit code is printed under in the standard user's log; `fails` is what the job says when it is not 0. */
export interface FenceFile {
  readonly path: string;
  readonly marker: string;
  readonly timeoutMs: number;
  readonly fails: string;
  /** Its slices, in the file's order; the first has no `from`: it begins at the file's first row. */
  readonly slices: readonly { readonly from?: string; readonly part: string }[];
}

const e2e = (name: string) => `test/fence/${name}.e2e.test.ts`;
const HALF_HOUR = 1_800_000;

/** In the order a part runs them. */
export const FENCE_FILES: readonly FenceFile[] = [
  // Lane PW: no placeholder folders in the home (srt-win patch 0006), first in its part, on the home as setup left it.
  { path: e2e("win-no-placeholders"), marker: "no-placeholders", timeoutMs: HALF_HOUR, fails: "the home's no-placeholder rows failed", slices: [{ part: "home" }] },
  // Lane PW: a folder made in the home after the engine started is readable to the next command (srt-win patch 0008).
  { path: e2e("win-new-folders"), marker: "new-folders", timeoutMs: HALF_HOUR, fails: "the new-folder rows failed", slices: [{ part: "folders" }] },
  // Lane PW: a bot's Bash at the fully automatic level, on the account as it is.
  { path: e2e("win-automatic-level"), marker: "automatic-level", timeoutMs: HALF_HOUR, fails: "a bot's Bash at the fully automatic level failed", slices: [{ part: "home" }] },
  // Lane PW: the folder of the sessions without a bot (`scratch\_`) is written only by its own session.
  { path: e2e("win-store-scratch"), marker: "store-scratch", timeoutMs: HALF_HOUR, fails: "the folder of the sessions without a bot was written by a bot's command, or its rows failed,", slices: [{ part: "home" }] },
  // Lane PW3: the person's Read deny rules in the shells of bots, their children, a routine and another environment.
  { path: e2e("win-bots-read-rules"), marker: "bots-read-rules", timeoutMs: HALF_HOUR, fails: "the Read rules in bots' shells failed", slices: [{ part: "bots" }] },
  // Lane M16: a bot's command the person allowed, run by MOSS in the background, writes in the bot's folder and is refused outside its reach.
  { path: "test/fence/approved-run-fence.test.ts", marker: "approved-run", timeoutMs: HALF_HOUR, fails: "a command the person allowed didn't write in the bot's folder, or wasn't refused outside its reach,", slices: [{ part: "home" }] },
  // Lane PW2: a pool account's loopback.
  { path: e2e("win-loopback"), marker: "loopback", timeoutMs: HALF_HOUR, fails: "a bot's loopback rows failed", slices: [{ part: "loopback" }] },
  // Lane PW: a fenced command's PATH and tools, and the write roots' run-later folders, links and forgets.
  { path: e2e("win-path"), marker: "win-path", timeoutMs: HALF_HOUR, fails: "the PATH and write-root rows failed", slices: [
    { part: "path" },
    // The two longest rows, on a runner of their own: each makes the stores and the pages it asks about itself. The rows after them look at what the
    // engine's stop leaves of the folders the first ones were granted, so they stay with those.
    { from: "deps: the person's dependency stores", part: "tools" },
    { from: "FACT: the loopback inside one bot command", part: "path" },
  ] },
  // Lane PW2: the person's Read deny rules in a coding session's Bash.
  { path: e2e("win-read-rules"), marker: "read-rules", timeoutMs: HALF_HOUR, fails: "the person's Read deny rules failed in a coding session's Bash", slices: [{ part: "path" }] },
  // Lane PW3: a bot's file tools at a path that goes through a junction in its scratch.
  { path: e2e("win-tool-junction"), marker: "tool-junction", timeoutMs: HALF_HOUR, fails: "the file tools through a junction rows failed", slices: [{ part: "folders" }] },
  // The suite itself. Its rows run in the administrator's job too (`e2e` in the workflow), in the same parts.
  { path: e2e("win-fenced"), marker: "win-fenced", timeoutMs: 900_000, fails: "the fenced suite failed", slices: [
    { part: "suite-a" },
    { from: "the heal's mechanics on a real runner", part: "suite-b" },
    { from: "two pool accounts stand on the same denied path", part: "suite-c" },
  ] },
];

/** Every part, in the files' order. */
export const FENCE_PARTS: readonly string[] = [...new Set(FENCE_FILES.flatMap((f) => f.slices.map((s) => s.part)))];
export const SUITE = "win-fenced";

/** The part of each row of `names` (a file's rows in their order). Throws when a slice begins at no row, at more than one, or out of order. */
export function partsOf(file: FenceFile, names: readonly string[]): readonly string[] {
  const starts = file.slices.map((s, i) => {
    if (s.from === undefined) { if (i !== 0) throw new Error(`${file.path}: only its first slice begins at the file's first row`); return 0; }
    const at = names.flatMap((n, k) => (n.startsWith(s.from!) ? [k] : []));
    if (at.length !== 1) throw new Error(`${file.path}: "${s.from}" begins ${at.length} rows, not one`);
    return at[0]!;
  });
  if (starts.some((s, i) => i > 0 && s <= starts[i - 1]!)) throw new Error(`${file.path}: its slices are out of the rows' order`);
  return names.map((_, k) => file.slices[starts.findLastIndex((s) => s <= k)]!.part);
}

/** The rows a file's own text registers, by name and in order: every `test("…"` and `test.skipIf(…)("…"` at the start of a line. */
export function rowNames(path: string, core = join(import.meta.dir, "..", "..")): readonly string[] {
  const text = readFileSync(join(core, path), "utf8");
  return [...text.matchAll(/^ *test(?:\.skipIf\([^)\n]*\))?\(("(?:[^"\\\n]|\\.)*")/gm)].map((m) => JSON.parse(m[1]!) as string);
}

/** The files of `part` (every file for "all"), each with the rows it must run. A file that registers its rows in a function of its own
 *  (approved-run-fence.test.ts, once per system) is never sliced, and `rows` counts what bun says it ran: `calls` of them. */
export function filesOf(part: string): readonly { path: string; marker: string; timeoutMs: number; fails: string; rows: number; names: readonly string[] }[] {
  if (part !== "all" && !FENCE_PARTS.includes(part)) throw new Error(`no part "${part}" (${FENCE_PARTS.join(", ")})`);
  return FENCE_FILES.flatMap((f) => {
    const own = f.path.endsWith("approved-run-fence.test.ts"), all = own ? [] : rowNames(f.path), parts = own ? [] : partsOf(f, all);
    const names = all.filter((_, k) => part === "all" || parts[k] === part);
    const rows = own ? (part === "all" || f.slices[0]!.part === part ? 3 : 0) : names.length;
    return rows === 0 ? [] : [{ path: f.path, marker: f.marker, timeoutMs: f.timeoutMs, fails: f.fails, rows, names }];
  });
}

type Row = Parameters<typeof bunTest>[1];
type RowTest = ((name: string, fn: Row, timeout?: number) => void) & { skipIf(cond: boolean): (name: string, fn: Row, timeout?: number) => void };

let running = "";
/** The row that is running, for the lines its commands print. */
export const rowNow = (): string => running;

/** The `test` of one of the files above: it registers the rows of this run's part alone, and says how many. */
export function partRows(marker: string): RowTest {
  const file = FENCE_FILES.find((f) => f.marker === marker);
  if (file === undefined) throw new Error(`no fence file "${marker}"`);
  const part = process.env.MOSS_WIN_FENCE_PART;
  const names = rowNames(file.path);
  const parts = partsOf(file, names);
  const here: string[] = [];
  const takes = (name: string): boolean => {
    const at = names.indexOf(name);
    if (at === -1) throw new Error(`${file.path}: win-parts.ts doesn't see the row "${name}": its name is no plain string at the start of a line`);
    const take = part === undefined || part === "" || part === "all" || parts[at] === part;
    if (take) here.push(name);
    return take;
  };
  beforeAll(() => { console.log(`[rows] ${marker} · part ${part ?? "all"}: ${here.length} of ${names.length} rows:\n${here.map((r) => `  ${r.slice(0, 110)}`).join("\n")}`); });
  const named = (name: string, fn: Row): Row => () => { running = name; return (fn as () => void | Promise<unknown>)(); };
  return Object.assign(
    (name: string, fn: Row, timeout?: number) => { if (takes(name)) bunTest(name, named(name, fn), timeout); },
    { skipIf: (cond: boolean) => (name: string, fn: Row, timeout?: number) => { if (takes(name)) bunTest.skipIf(cond)(name, named(name, fn), timeout); } },
  );
}

// `bun win-parts.ts list <part>`: what the PowerShell scripts read. `suite <part>`: the part's slice of the suite alone (the administrator's job).
if (import.meta.main) {
  const [what, part = "all"] = process.argv.slice(2);
  if (what !== "list" && what !== "suite") { console.error("usage: bun win-parts.ts list|suite <part>"); process.exit(2); }
  const files = filesOf(part).filter((f) => what === "list" || f.marker === SUITE);
  if (files.length === 0) { console.error(`part "${part}" has no rows of the suite`); process.exit(1); }
  console.log(JSON.stringify(files.map(({ names: _, ...f }) => f)));
}
