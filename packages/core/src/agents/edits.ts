// What a coding agent's call did to files, as the conversation shows it: each file's path, the lines added and removed, and whether
// it is new, gone or renamed. Counted here, by one count for every agent (`diffs/count.ts`), from the text before and after: never a
// number an agent gives. The changed lines themselves are kept beside the record (`diffs/edit-lines.ts`), never in it.
//
// Where the text before and after comes from:
// * MOSS's own agent hands on no text over ACP: `EditWatch` reads the file just before and just after the call, in this process.
// * Claude Code: the changed stretches of the file as its edit left it. They come in an update of their own after the edit, before the
//   call's end or after it; until then the call holds what was asked for, so an end is counted again when they come (`late`).
// * Codex: each stretch its patch changed, with the call's start.
// * OpenCode: the whole file before and after, with the call's end.
import { readFile, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { HookCallbackMatcher } from "@waifucave/clover-agent-sdk";
import { FILE_EDITS_MAX, FILE_EDIT_PATH_MAX, FILE_EDITS_PATHS_MAX, FileEdit } from "@waifucave/moss-protocol";
import { z } from "zod";
import { COUNT_TEXT_MAX, countLines } from "../diffs/count";
import { type EditLines, stretch } from "../diffs/edit-lines";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | undefined => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : undefined);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const text = (v: unknown): string | null | undefined => (typeof v === "string" ? v : v === null || v === undefined ? null : undefined);

/** A path as the session's changes list it (`session.diff`): inside the session's folder by its place there, with `/` between; one
 *  outside the folder as the agent wrote it. */
export function placeOf(root: string, path: string): string {
  if (!isAbsolute(path)) return path.replace(/^\.\//, "");
  const at = relative(root, path);
  return at === "" || at === ".." || at.startsWith(`..${sep}`) || isAbsolute(at) ? path : sep === "/" ? at : at.split(sep).join("/");
}

/** The edits as they are kept: nothing for a file whose lines stayed as they were, and bounded (they ride in a record that is stored
 *  and sent to every device). */
function kept(root: string, edits: readonly FileEdit[]): FileEdit[] {
  const out: FileEdit[] = [];
  let room = FILE_EDITS_PATHS_MAX;
  for (const raw of edits) {
    const e = { ...raw, path: placeOf(root, raw.path) };
    if (e.change === undefined && e.added === 0 && e.removed === 0) continue;
    if (e.path === "" || e.path.length > FILE_EDIT_PATH_MAX || e.path.length > room || out.length >= FILE_EDITS_MAX) continue;
    room -= e.path.length;
    out.push(e);
  }
  return out;
}

const edit = (path: string, count: { added: number; removed: number } | undefined, change?: FileEdit["change"]): FileEdit =>
  ({ path, ...(count === undefined ? {} : count), ...(change === undefined ? {} : { change }) });

/** The files OpenCode says a finished call removed (its result's `metadata.files`): its text after is empty, as an emptied file's is. */
function goneBy(rawOutput: unknown): string[] {
  const files = obj(obj(rawOutput)?.["metadata"])?.["files"];
  if (!Array.isArray(files)) return [];
  return files.flatMap((f) => { const file = str(obj(f)?.["file"]); return obj(f)?.["status"] === "deleted" && file !== undefined ? [file] : []; });
}

/** What a finished call did to files, from the diffs in its ACP `content`. A file the call names as edited with no diff of it (one too
 *  large to send) stands with no numbers. Undefined: the call says nothing about files. */
export function editsOfCall(call: { kind: string; fields: Obj }, root: string): FileEdit[] | undefined {
  const content = Array.isArray(call.fields["content"]) ? (call.fields["content"] as unknown[]) : [];
  interface Seen { count: { added: number; removed: number } | undefined; pieces: number; fresh: boolean; gone: boolean; moved: boolean }
  const files = new Map<string, Seen>();
  const gone = goneBy(call.fields["rawOutput"]);
  for (const item of content) {
    const d = obj(item);
    const path = str(d?.["path"]);
    if (d?.["type"] !== "diff" || path === undefined) continue;
    const before = text(d["oldText"]);
    const after = text(d["newText"]) ?? "";
    if (before === undefined) continue;
    const said = str(obj(d["_meta"])?.["kind"]);
    const f = files.get(path) ?? { count: { added: 0, removed: 0 }, pieces: 0, fresh: false, gone: false, moved: false };
    const count = countLines(before ?? "", after);
    f.count = f.count === undefined || count === undefined ? undefined : { added: f.count.added + count.added, removed: f.count.removed + count.removed };
    f.pieces++;
    f.fresh = before === null && f.pieces === 1;
    f.gone ||= said === "delete" || (after === "" && gone.some((g) => path === g || path.endsWith(`/${g}`) || path.endsWith(`\\${g}`)));
    f.moved ||= said === "update" && before === "" && after === "";
    files.set(path, f);
  }
  if (files.size === 0) {
    if (call.kind !== "edit" || !Array.isArray(call.fields["locations"])) return undefined;
    const named = new Set((call.fields["locations"] as unknown[]).flatMap((l) => { const p = str(obj(l)?.["path"]); return p === undefined ? [] : [p]; }));
    return named.size === 0 ? undefined : kept(root, [...named].map((p) => edit(p, undefined)));
  }
  return kept(root, [...files].map(([path, f]) => edit(path, f.count, f.gone ? "deleted" : f.fresh ? "added" : f.moved ? "renamed" : undefined)));
}

/** The lines one file's edit changed, on their way to be kept; `file` is the file itself, for the read rules to judge. */
export interface MadeLines extends EditLines { file: string }

/** The lines a finished call changed, from the diffs in its ACP `content`: one entry a file `edits` names. A stretch has line numbers
 *  where they are known: a whole file's, or those the call's `locations` give, one a stretch (Claude Code); Codex gives none. */
export function linesOfCall(call: { fields: Obj }, root: string, edits: readonly FileEdit[]): MadeLines[] {
  const list = (v: unknown): Obj[] => (Array.isArray(v) ? (v as unknown[]).flatMap((x) => { const o = obj(x); return o === undefined ? [] : [o]; }) : []);
  const diffs = list(call.fields["content"]).filter((d) => d["type"] === "diff");
  const at = list(call.fields["locations"]);
  const whole = Array.isArray(obj(obj(call.fields["rawOutput"])?.["metadata"])?.["files"]);
  return edits.flatMap((e) => {
    const pieces = diffs.filter((d) => str(d["path"]) !== undefined && placeOf(root, str(d["path"])!) === e.path);
    const file = str(pieces[0]?.["path"]);
    if (file === undefined || (e.added === 0 && e.removed === 0)) return [];
    if (e.added === undefined) return [{ path: e.path, file: resolve(root, file) }];
    const starts = at.filter((l) => str(l["path"]) === file).map((l) => l["line"]);
    let shift = 0;
    const patch = pieces.map((d, i) => {
      const before = text(d["oldText"]) ?? null, after = text(d["newText"]) ?? "";
      const kind = str(obj(d["_meta"])?.["kind"]);
      const line = starts.length === pieces.length && Number.isInteger(starts[i]) ? starts[i] as number : undefined;
      const from = line !== undefined ? { old: line - shift, new: line } : before === null || kind === "delete" || (whole && pieces.length === 1) ? { old: 1, new: 1 } : undefined;
      const n = countLines(before ?? "", after);
      shift += (n?.added ?? 0) - (n?.removed ?? 0);
      return stretch(before ?? "", after, from);
    }).join("");
    return [{ path: e.path, file: resolve(root, file), patch }];
  });
}

const WATCHED: Readonly<Record<string, string>> = { Edit: "file_path", Write: "file_path", NotebookEdit: "notebook_path" };
/** The calls whose text before, or whose result, waits to be asked for. */
const WATCHED_MAX = 256;
/** Reading a file for its lines never holds a call for longer. */
const READ_S = 10;

/** A text file's whole text, `null` where there is no file, undefined for one that isn't read (not a file, or too large). */
async function textAt(path: string): Promise<string | null | undefined> {
  try {
    const s = await stat(path);
    if (!s.isFile() || s.size > COUNT_TEXT_MAX) return undefined;
    return await readFile(path, "utf8");
  } catch (err) {
    return (err as { code?: unknown }).code === "ENOENT" ? null : undefined;
  }
}

/** What the edits of MOSS's own agent did: its file tools' files, read before and after each call. It decides nothing about a call. */
export class EditWatch {
  readonly #before = new Map<string, { path: string; text: string | null | undefined }>();
  readonly #done = new Map<string, FileEdit[]>();
  readonly #lines = new Map<string, MadeLines[]>();

  constructor(readonly root: string) {}

  #keep<T>(map: Map<string, T>, id: string, value: T): void {
    map.delete(id);
    map.set(id, value);
    while (map.size > WATCHED_MAX) map.delete(map.keys().next().value!);
  }

  #fileOf(raw: unknown): { id: string; path: string } | undefined {
    const c = raw as { tool_name?: unknown; tool_input?: unknown; tool_use_id?: unknown };
    const key = typeof c.tool_name === "string" ? WATCHED[c.tool_name] : undefined;
    const path = key === undefined ? undefined : str(obj(c.tool_input)?.[key]);
    return path === undefined || path === "" || typeof c.tool_use_id !== "string" ? undefined : { id: c.tool_use_id, path: isAbsolute(path) ? path : resolve(this.root, path) };
  }

  /** Last of the hooks before a call: the path is then the one the tool opens. */
  readonly before: HookCallbackMatcher = {
    matcher: Object.keys(WATCHED).join("|"),
    timeout: READ_S,
    hooks: [async (raw) => {
      const file = this.#fileOf(raw);
      if (file !== undefined) this.#keep(this.#before, file.id, { path: file.path, text: await textAt(file.path) });
      return {};
    }],
  };

  readonly after: HookCallbackMatcher = {
    matcher: Object.keys(WATCHED).join("|"),
    timeout: READ_S,
    hooks: [async (raw) => {
      const file = this.#fileOf(raw);
      const was = file === undefined ? undefined : this.#before.get(file.id);
      if (file === undefined || was === undefined) return {};
      this.#before.delete(file.id);
      const now = await textAt(was.path);
      // No file here before or after: another environment holds it, and the call ran there.
      if (now === null) return {};
      const count = was.text === undefined || now === undefined ? undefined : countLines(was.text ?? "", now);
      const edits = kept(this.root, [edit(was.path, count, was.text === null ? "added" : undefined)]);
      this.#keep(this.#done, file.id, edits);
      if (edits.length > 0) this.#keep(this.#lines, file.id, [{ path: edits[0]!.path, file: was.path, ...(count === undefined ? {} : { patch: stretch(was.text ?? "", now!, { old: 1, new: 1 }) }) }]);
      return {};
    }],
  };

  /** What a finished call did, asked once. A call that ran on another environment left nothing to read here: an Edit's own two texts
   *  then say what it replaced, and a Write's file stands with no numbers. */
  take(id: string, call: { kind: string; rawInput?: unknown }): FileEdit[] | undefined {
    const done = this.#done.get(id);
    this.#done.delete(id);
    this.#before.delete(id);
    if (done !== undefined) return done;
    const input = obj(call.rawInput);
    const path = str(input?.["file_path"]) ?? str(input?.["notebook_path"]);
    if (call.kind !== "edit" || path === undefined) return undefined;
    const from = str(input?.["old_string"]);
    const to = str(input?.["new_string"]);
    const count = from === undefined || to === undefined || from === "" || input?.["replace_all"] === true ? undefined : countLines(from, to);
    const edits = kept(this.root, [edit(path, count)]);
    if (edits.length > 0 && count !== undefined) this.#keep(this.#lines, id, [{ path: edits[0]!.path, file: resolve(this.root, path), patch: stretch(from!, to!, undefined) }]);
    return edits;
  }

  /** The lines of the call `take` was asked for, once. */
  takeLines(id: string): MadeLines[] {
    const lines = this.#lines.get(id) ?? [];
    this.#lines.delete(id);
    return lines;
  }
}

const Edits = z.array(FileEdit).min(1).max(FILE_EDITS_MAX);
/** A record's `edits`, read again (a log may come from elsewhere). */
export function editsOfRecord(raw: unknown): FileEdit[] | undefined {
  if (raw === undefined) return undefined;
  const parsed = Edits.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}
