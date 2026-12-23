// What a coding session's steps did to files: one entry per file, however many edits it had. The engine counted each edit
// (`tool_result.edits`); this only adds them up. Pure.
import type { FileEdit, MadeEdit, ToolCall } from "./types";

/** A call's `edits`, read as every field of an event is: an entry that doesn't hold is left out. */
export function readEdits(raw: unknown): FileEdit[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const count = (v: unknown): number | undefined => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : undefined);
  const out: FileEdit[] = [];
  for (const e of raw as unknown[]) {
    const r = e !== null && typeof e === "object" ? (e as Record<string, unknown>) : undefined;
    if (typeof r?.path !== "string" || r.path === "") continue;
    const added = count(r.added);
    const removed = count(r.removed);
    const change = r.change === "added" || r.change === "deleted" || r.change === "renamed" ? r.change : undefined;
    out.push({ path: r.path, ...(added !== undefined && removed !== undefined ? { added, removed } : {}), ...(change !== undefined ? { change } : {}) });
  }
  return out.length > 0 ? out : undefined;
}

/** The files the calls changed (a script's own calls too), in the order each first came. A file whose edits can't all be counted has no
 *  numbers; one that was made and then edited stays new, and one gone at the end is gone. */
export function editedFiles(calls: readonly ToolCall[]): FileEdit[] {
  const files = new Map<string, FileEdit>();
  const add = (call: ToolCall) => {
    for (const e of call.edits ?? []) {
      const was = files.get(e.path);
      if (was === undefined) {
        files.set(e.path, { ...e });
        continue;
      }
      const change = e.change === "deleted" ? "deleted" : was.change === "deleted" ? undefined : was.change ?? e.change;
      files.set(e.path, {
        path: e.path,
        ...(was.added !== undefined && was.removed !== undefined && e.added !== undefined && e.removed !== undefined ? { added: was.added + e.added, removed: was.removed + e.removed } : {}),
        ...(change !== undefined ? { change } : {}),
      });
    }
    for (const child of call.children ?? []) add(child);
  };
  for (const call of calls) add(call);
  return [...files.values()];
}

/** Every edit the calls made, one by one in their order (a script's own calls too). */
export function madeBy(calls: readonly ToolCall[]): MadeEdit[] {
  return calls.flatMap((c) => [...(c.edits ?? []).map((e) => ({ call: c.callId, ...e })), ...madeBy(c.children ?? [])]);
}

/** The lines added and removed in all of them; a file that couldn't be counted adds nothing. */
export function countsOf(files: readonly FileEdit[]): { added: number; removed: number } {
  return files.reduce((sum, f) => ({ added: sum.added + (f.added ?? 0), removed: sum.removed + (f.removed ?? 0) }), { added: 0, removed: 0 });
}

/** What was done to them in a word: files that are all new were created, files that are all gone deleted. */
export function editVerb(files: readonly FileEdit[]): "edited" | "created" | "deleted" | "renamed" {
  const all = (change: FileEdit["change"]) => files.length > 0 && files.every((f) => f.change === change);
  return all("added") ? "created" : all("deleted") ? "deleted" : files.length > 0 && files.every((f) => f.change === "renamed" && f.added === 0 && f.removed === 0) ? "renamed" : "edited";
}

/** How each file is named: its own name, with its folder where another one here has the same. */
export function namesOf(files: readonly FileEdit[]): string[] {
  const parts = files.map((f) => f.path.split(/[\\/]/).filter(Boolean));
  const tail = (p: readonly string[], n: number) => p.slice(-n).join("/");
  return parts.map((p, i) => {
    for (let n = 1; n <= 4; n++) if (n >= p.length || !parts.some((q, j) => j !== i && tail(q, n) === tail(p, n))) return tail(p, n) || files[i]!.path;
    return tail(p, 4);
  });
}

/** A long name in two parts: the first gives way and fades, the last (its end and its ending) always shows. */
export function nameParts(name: string): { head: string; tail: string } {
  const keep = Math.min(14, Math.floor(name.length / 2));
  return name.length <= 16 ? { head: name, tail: "" } : { head: name.slice(0, name.length - keep), tail: name.slice(name.length - keep) };
}

const CODE = /\.(astro|c|cc|cpp|cs|dart|ex|go|h|hpp|html?|java|jsx?|kts?|lua|m|mjs|cjs|mm|mts|cts|php|py|rb|rs|scala|sh|sql|svelte|swift|tsx?|vue|xml|zig|zsh)$/i;
const KINDS: readonly (readonly [RegExp, FileIcon])[] = [
  [/\.(png|jpe?g|gif|webp|avif|heic|svg|ico|bmp|tiff?)$/i, "image"],
  [/\.(css|scss|sass|less|styl)$/i, "file-style"],
  [/\.(md|mdx|txt|rst|adoc)$/i, "file-text"],
  [/\.(json|jsonc|json5|ya?ml|toml|ini|conf|env|lock|plist|properties)$/i, "file-config"],
];
export type FileIcon = "code" | "image" | "file-style" | "file-text" | "file-config" | "file";
export function fileIcon(path: string): FileIcon {
  return CODE.test(path) ? "code" : (KINDS.find(([ending]) => ending.test(path))?.[1] ?? "file");
}

/** A bar's length in points: from a dot for a line, by the same measure in every box, so a bar never changes for what another file did. */
export function barLength(lines: number): number {
  return lines <= 0 ? 0 : Math.round(Math.min(32, Math.max(4, 3 * Math.sqrt(lines))) * 10) / 10;
}
