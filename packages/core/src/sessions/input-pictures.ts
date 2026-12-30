// The pictures a plugin tool's call names (`moss/inputFiles`, `runtime-sdk/turn-loop/plugin-extras.ts`): read as the session's own Read reads them, and copied
// into the tool's temporary folder for the call.
//
// * A file is named by its library id (`file-by-id.ts`'s one rule: it is of this conversation) or, by a session that is no bot's, by its path. A bot names ids,
//   as with its messages.
// * A path is judged by the judge `send_file` and a message use (`replyRefusal`: the person's read rules, the guarded files, a bot's fence). A file on another
//   environment is read there, as this session reads it.
// * What a card says of a call can hang on how large its pictures are: they are looked at before it, by the same reading and the same checks, of which only
//   the first bytes are taken (`lookAtInputPictures`).
// * Pictures only, told by their first bytes, and no more than one message on the plugin's link carries.
import { open, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { fileIdsIn, isFileId } from "./file-by-id";
import type { KeptFiles } from "./kept-files";
import { HEADER_MAX, shownSizeOf } from "./picture-previews";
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

/** `size`: the whole file's, where only its first bytes were taken. */
type Read = { bytes: Uint8Array; size: number } | { refused: string };
export type ShownSize = { width: number; height: number };

const kindOf = (b: Uint8Array): "png" | "jpg" | "webp" | "gif" | undefined => {
  const at = (i: number, s: string) => [...s].every((c, k) => b[i + k] === c.charCodeAt(0));
  if (b[0] === 0x89 && at(1, "PNG")) return "png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (at(0, "RIFF") && at(8, "WEBP")) return "webp";
  return at(0, "GIF8") ? "gif" : undefined;
};
const TOO_MUCH = `The pictures are more than ${INPUT_PICTURES_BYTES / (1024 * 1024)} MB together. Name fewer or smaller ones.`;

async function readAt(d: InputPicturesDeps, named: string, left: number, most: number): Promise<Read> {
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
      const bytes = new Uint8Array(Math.min(most, st.size));
      try {
        for (let n = 0; n < bytes.length; ) {
          const piece = await d.readTree(path, n, Math.min(PIECE, bytes.length - n));
          if (piece.length === 0) return { refused: "That picture changed while it was read." };
          bytes.set(piece.subarray(0, bytes.length - n), n);
          n += piece.length;
        }
      } catch {
        return { refused: "That picture couldn't be read." };
      }
      return { bytes, size: st.size };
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
  if (most >= st.size) return { bytes: await readFile(real), size: st.size };
  const h = await open(real, "r");
  try {
    const head = Buffer.alloc(most), { bytesRead } = await h.read(head, 0, most, 0);
    return { bytes: head.subarray(0, bytesRead), size: st.size };
  } finally { await h.close(); }
}

async function readRef(d: InputPicturesDeps, ref: string, left: number, most = Infinity): Promise<Read> {
  if (!isFileId(ref)) return d.bot === undefined ? readAt(d, ref, left, most) : { refused: "Name a picture by its file_… id." };
  const found = await d.files.byId?.(ref);
  if (found === undefined) return { refused: "There is no library here to take a picture from." };
  if ("refused" in found) return { refused: `${ref}: ${found.refused}.` };
  if ("path" in found) return readAt(d, found.path, left, most);
  const w = await d.kept?.where(ref);
  if (d.kept !== undefined && w !== undefined && "file" in w) {
    if (w.file.size > left) return { refused: TOO_MUCH };
    const bytes = new Uint8Array(Math.min(most, w.file.size));
    for (let n = 0; n < bytes.length; ) {
      const piece = await d.kept.piece(w, n, Math.min(PIECE, bytes.length - n), d.session);
      if (piece.length === 0) return { refused: "That picture couldn't be read." };
      bytes.set(piece.subarray(0, bytes.length - n), n);
      n += piece.length;
    }
    return { bytes, size: w.file.size };
  }
  const at = found.entry.treePath ?? found.entry.written;
  return at === undefined || fileIdsIn(at).length > 0 ? { refused: `${ref}: the library doesn't have it.` } : readAt(d, at, left, most);
}

/** Each named picture once, read and checked in order. */
async function eachPicture(d: InputPicturesDeps, refs: readonly string[], most: number, signal: AbortSignal | undefined, take: (ref: string, i: number, bytes: Uint8Array, kind: string) => void | Promise<void>): Promise<{ refused: string } | undefined> {
  const named = [...new Set(refs)];
  if (named.length > INPUT_PICTURES_MAX) return { refused: `At most ${INPUT_PICTURES_MAX} pictures can be given at once.` };
  let left = INPUT_PICTURES_BYTES;
  for (const [i, ref] of named.entries()) {
    if (signal?.aborted) return { refused: "Stopped." };
    const read = await readRef(d, ref, left, most);
    if ("refused" in read) return read;
    const kind = kindOf(read.bytes);
    if (kind === undefined) return { refused: "Only pictures can be given here (PNG, JPEG, WebP or GIF)." };
    left -= read.size;
    await take(ref, i, read.bytes, kind);
  }
  return undefined;
}
const shownIn = (bytes: Uint8Array): ShownSize | undefined => shownSizeOf(Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.length, HEADER_MAX)));

/** Copies of the named pictures in `into`, by the name the call gave each, and how large each is shown. */
export async function copyInputPictures(d: InputPicturesDeps, refs: readonly string[], into: string, signal?: AbortSignal): Promise<{ by: ReadonlyMap<string, string>; shown: ReadonlyMap<string, ShownSize> } | { refused: string }> {
  const by = new Map<string, string>(), shown = new Map<string, ShownSize>();
  const no = await eachPicture(d, refs, Infinity, signal, async (ref, i, bytes, kind) => {
    const copy = join(into, `${i + 1}.${kind}`), size = shownIn(bytes);
    await writeFile(copy, bytes, { mode: 0o600, flag: "wx" });
    by.set(ref, copy);
    if (size !== undefined) shown.set(ref, size);
  });
  return no ?? { by, shown };
}

/** How large each named picture is shown, from its first bytes, or why the call can't have it. Nothing is copied. */
export async function lookAtInputPictures(d: InputPicturesDeps, refs: readonly string[], signal?: AbortSignal): Promise<{ shown: ReadonlyMap<string, ShownSize> } | { refused: string }> {
  const shown = new Map<string, ShownSize>();
  const no = await eachPicture(d, refs, HEADER_MAX, signal, (ref, _i, bytes) => { const size = shownIn(bytes); if (size !== undefined) shown.set(ref, size); });
  return no ?? { shown };
}
