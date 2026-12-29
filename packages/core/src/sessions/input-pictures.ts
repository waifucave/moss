// The pictures a plugin tool's call names (`moss/inputFiles`, `runtime-sdk/turn-loop/plugin-extras.ts`): read as the session's own Read reads them, and copied
// into the tool's temporary folder for the call.
//
// * A file is named by its library id (`file-by-id.ts`'s one rule: it is of this conversation) or, by a session that is no bot's, by its path. A bot names ids,
//   as with its messages.
// * A path is judged by the judge `send_file` and a message use (`replyRefusal`: the person's read rules, the guarded files, a bot's fence). A file on another
//   environment is read there, as this session reads it.
// * Pictures only, told by their first bytes, and no more than one message on the plugin's link carries.
import { readFile, realpath, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { fileIdsIn, isFileId } from "./file-by-id";
import type { KeptFiles } from "./kept-files";
import type { ReplyFilesDeps } from "./reply-files";

export const INPUT_PICTURES_MAX = 16;
export const INPUT_PICTURES_BYTES = 16 * 1024 * 1024;
const PIECE = 3 * 1024 * 1024;

export interface InputPicturesDeps {
  files: Pick<ReplyFilesDeps, "byId" | "locateTree" | "refusal" | "statTree">;
  kept?: KeptFiles | undefined;
  /** A piece of a file on another environment, read there as this session reads it. */
  readTree(tree: string, offset: number, length: number): Promise<Uint8Array>;
  session: string;
  bot?: string | undefined;
  /** For a session attached to another environment: what a full path names there, in the folder tree. */
  elsewhere?: ((absolute: string) => string | undefined) | undefined;
}

type Read = { bytes: Uint8Array } | { refused: string };

const kindOf = (b: Uint8Array): "png" | "jpg" | "webp" | "gif" | undefined => {
  const at = (i: number, s: string) => [...s].every((c, k) => b[i + k] === c.charCodeAt(0));
  if (b[0] === 0x89 && at(1, "PNG")) return "png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (at(0, "RIFF") && at(8, "WEBP")) return "webp";
  return at(0, "GIF8") ? "gif" : undefined;
};
const TOO_MUCH = `The pictures are more than ${INPUT_PICTURES_BYTES / (1024 * 1024)} MB together. Name fewer or smaller ones.`;

async function readAt(d: InputPicturesDeps, named: string, left: number): Promise<Read> {
  let path = named;
  if (d.elsewhere !== undefined && isAbsolute(named)) {
    const there = d.elsewhere(named);
    if (there === undefined) return { refused: "That picture isn't there." };
    path = there;
  }
  let local: string | undefined = isAbsolute(path) ? path : undefined;
  if (/^(home|disk|bots)\//.test(path)) {
    const place = d.files.locateTree(path);
    if (place === undefined) return { refused: "That isn't a file here." };
    if (place.local) local = place.path;
    else {
      const st = await d.files.statTree?.(path);
      if (typeof st !== "object") return { refused: st === "offline" ? "The environment that picture is on can't be reached." : "That picture isn't there." };
      if (st.size > left) return { refused: TOO_MUCH };
      const bytes = new Uint8Array(st.size);
      try {
        for (let n = 0; n < st.size; ) {
          const piece = await d.readTree(path, n, Math.min(PIECE, st.size - n));
          if (piece.length === 0) return { refused: "That picture changed while it was read." };
          bytes.set(piece.subarray(0, st.size - n), n);
          n += piece.length;
        }
      } catch {
        return { refused: "That picture couldn't be read." };
      }
      return { bytes };
    }
  }
  if (local === undefined) return { refused: "Name a picture by its full path or its file_… id." };
  const real = await realpath(local).catch(() => undefined);
  if (real === undefined) return { refused: "That picture isn't there." };
  const why = await d.files.refusal(real);
  if (why !== undefined) return { refused: `It wasn't read: ${why}.` };
  const st = await stat(real).catch(() => undefined);
  if (st?.isFile() !== true) return { refused: "That picture isn't there." };
  if (st.size > left) return { refused: TOO_MUCH };
  return { bytes: await readFile(real) };
}

async function readRef(d: InputPicturesDeps, ref: string, left: number): Promise<Read> {
  if (!isFileId(ref)) return d.bot === undefined ? readAt(d, ref, left) : { refused: "Name a picture by its file_… id." };
  const found = await d.files.byId?.(ref);
  if (found === undefined) return { refused: "There is no library here to take a picture from." };
  if ("refused" in found) return { refused: `${ref}: ${found.refused}.` };
  if ("path" in found) return readAt(d, found.path, left);
  const w = await d.kept?.where(ref);
  if (d.kept !== undefined && w !== undefined && "file" in w) {
    if (w.file.size > left) return { refused: TOO_MUCH };
    const bytes = new Uint8Array(w.file.size);
    for (let n = 0; n < w.file.size; ) {
      const piece = await d.kept.piece(w, n, Math.min(PIECE, w.file.size - n), d.session);
      if (piece.length === 0) return { refused: "That picture couldn't be read." };
      bytes.set(piece, n);
      n += piece.length;
    }
    return { bytes };
  }
  const at = found.entry.treePath ?? found.entry.written;
  return at === undefined || fileIdsIn(at).length > 0 ? { refused: `${ref}: the library doesn't have it.` } : readAt(d, at, left);
}

/** Copies of the named pictures in `into`, by the name the call gave each. */
export async function copyInputPictures(d: InputPicturesDeps, refs: readonly string[], into: string, signal?: AbortSignal): Promise<{ by: ReadonlyMap<string, string> } | { refused: string }> {
  const named = [...new Set(refs)];
  if (named.length > INPUT_PICTURES_MAX) return { refused: `At most ${INPUT_PICTURES_MAX} pictures can be given at once.` };
  const by = new Map<string, string>();
  let left = INPUT_PICTURES_BYTES;
  for (const [i, ref] of named.entries()) {
    if (signal?.aborted) return { refused: "Stopped." };
    const read = await readRef(d, ref, left);
    if ("refused" in read) return read;
    const kind = kindOf(read.bytes);
    if (kind === undefined) return { refused: "Only pictures can be given here (PNG, JPEG, WebP or GIF)." };
    left -= read.bytes.length;
    const copy = join(into, `${i + 1}.${kind}`);
    await writeFile(copy, read.bytes, { mode: 0o600, flag: "wx" });
    by.set(ref, copy);
  }
  return { by };
}
