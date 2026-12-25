// The MOSS folder on the person's phone (`files.phone`): one folder the person sees in the phone's own Files app, which the
// agents of their paired computers read and write with the file tools they have. The phone serves this folder and nothing
// else: no photos, no other app's files.
//
// The engine opens a link stream labelled `files.phone` (priority `files`, meta `{ v: 1 }`) to a paired phone, which serves it
// while its MOSS app is open. One JSON message per stream write. The phone says first `{ ev: "ready", v: 1 }`.
//
//   engine -> phone   { id, method, params }
//   phone -> engine   { id, ok: true, value }  or  { id, ok: false, error: { code, message } }
//
// Eight calls, and no other is served. A path is relative to the folder, its parts joined by `/`, `""` the folder itself; the
// phone refuses one that is absolute, has an empty, `.` or `..` part, a backslash or a NUL, or passes through a link.
//
//   files.list    { path, after? }             -> { entries, more }   one folder's entries by name, a page at a time
//   files.stat    { path }                     -> { entry }           `null` where nothing is
//   files.read    { path, offset, length }     -> { data, size }      base64; at most `PHONE_FILES_PIECE_BYTES`
//   files.upload  { upload, offset, data }     -> { have }            the bytes go to a place of the app's own, not the folder;
//                                                                     at another offset than what is there nothing is written
//                                                                     and `have` says where to go on
//   files.commit  { upload, path, size, replace } -> { entry }        the whole upload put in its place, its folders made;
//                                                                     without `replace` a name that is taken is a `conflict`
//   files.mkdir   { path }                     -> { entry }
//   files.move    { from, to }                 -> { entry }           within the folder; never over something that is there
//   files.remove  { path }                     -> { removed }         a file, or a folder with what is in it
//
// A stream may come through another of the person's computers, the one the phone is linked to: opened to that computer with
// `for`, the phone's device id, it is passed on as it is (`links/through-here.ts`).
import { z } from "zod";
import { Timestamp } from "./common";
import { utf16 } from "./strings";

export const PHONE_FILES_LABEL = "files.phone";
/** Named in `protocol.hello`'s features by a phone app that serves its MOSS folder. */
export const PHONE_FILES_FEATURE = "phone-files";
/** The most bytes one `files.read` or `files.upload` carries, before base64 (the phone takes at most 1 MiB in one message). */
export const PHONE_FILES_PIECE_BYTES = 384 * 1024;
/** The most entries one `files.list` answer carries. */
export const PHONE_FILES_LIST_MAX = 1_000;

export const PHONE_FILES_METHODS = ["files.list", "files.stat", "files.read", "files.upload", "files.commit", "files.mkdir", "files.move", "files.remove"] as const;
export type PhoneFilesMethod = (typeof PHONE_FILES_METHODS)[number];

export const PhoneFilesRequest = z.object({ id: z.number().int().nonnegative(), method: z.enum(PHONE_FILES_METHODS), params: z.record(z.string(), z.unknown()) });
export type PhoneFilesRequest = z.infer<typeof PhoneFilesRequest>;

/** Why a call was refused: `outside` a path that leaves the folder, `not_found`, `conflict` a name that is taken, `invalid`, `full` no
 *  room on the phone, `failed` anything else. */
export const PhoneFilesReply = z.discriminatedUnion("ok", [
  z.object({ id: z.number().int().nonnegative(), ok: z.literal(true), value: z.unknown() }),
  z.object({ id: z.number().int().nonnegative(), ok: z.literal(false), error: z.object({ code: utf16(64, 1), message: utf16(2048) }) }),
]);
export type PhoneFilesReply = z.infer<typeof PhoneFilesReply>;
export const PhoneFilesReady = z.object({ ev: z.literal("ready"), v: z.literal(1) });

/** An entry of the folder; `path` is relative to it. */
export const PhoneFileEntry = z.object({ path: utf16(4096), type: z.enum(["file", "dir", "other"]), size: z.number().int().nonnegative(), modifiedAt: Timestamp });
export type PhoneFileEntry = z.infer<typeof PhoneFileEntry>;

/** What each call answers. */
export const PHONE_FILES_ANSWERS = {
  "files.list": z.object({ entries: z.array(PhoneFileEntry).max(PHONE_FILES_LIST_MAX), more: z.boolean() }),
  "files.stat": z.object({ entry: PhoneFileEntry.nullable() }),
  "files.read": z.object({ data: z.string(), size: z.number().int().nonnegative() }),
  "files.upload": z.object({ have: z.number().int().nonnegative() }),
  "files.commit": z.object({ entry: PhoneFileEntry }),
  "files.mkdir": z.object({ entry: PhoneFileEntry }),
  "files.move": z.object({ entry: PhoneFileEntry }),
  "files.remove": z.object({ removed: z.boolean() }),
} as const;
export type PhoneFilesAnswer<M extends PhoneFilesMethod> = z.infer<(typeof PHONE_FILES_ANSWERS)[M]>;
