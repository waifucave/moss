// What the person wrote and attached and has not sent, by session: it stays with its session while the window goes to another one, or to another page, and
// comes back with it. In this document's memory; a document that replaces this one is handed it (`useCarried`), and a window that opens later has it from what
// the app keeps on this computer (`useKeptHere`, the composer's entry).
import type { PictureMediaType } from "./entry";

/** A file held in the box. */
export interface HeldFile {
  id: string;
  name: string;
  /** A picture's; any other file has none. */
  mediaType?: PictureMediaType;
  previewUrl?: string;
  /** Its bytes, read when it was attached (the send itself stays inside its key press or click). */
  bytes: Promise<Uint8Array>;
  /** The same, once they are read. */
  data?: Uint8Array;
  /** The app's word for where it lies on this computer, by which it is there again in a window that opens later; none for a picture that was pasted. */
  at?: string;
  /** The same, on its way. */
  lies?: Promise<string | undefined>;
  /** A part of a page: the page it is of, and what the page says there, a file of its own that goes along with the picture. */
  place?: string;
  words?: { name: string; data: Uint8Array };
}

export interface Unsent { readonly draft: string; readonly files: readonly HeldFile[] }

const NOTHING: Unsent = { draft: "", files: [] };
const all = new Map<string, Unsent>();
let last = 0;

export const unsentOf = (session: string): Unsent => all.get(session) ?? NOTHING;

export function keepUnsent(session: string, next: Partial<Unsent>): void {
  const was = unsentOf(session);
  const is = { ...was, ...next };
  // A preview's address holds the whole picture until it is given back.
  for (const f of was.files) if (f.previewUrl !== undefined && !is.files.includes(f)) URL.revokeObjectURL(f.previewUrl);
  if (is.draft === "" && is.files.length === 0) all.delete(session);
  else all.set(session, is);
}

/** A name for the next file, never one that is held. */
export const nextFileId = (): string => `attached-${++last}`;

/** Another document's, as data: the bytes that were read by then. */
export type CarriedUnsent = { session: string; draft: string; files: Omit<HeldFile, "bytes" | "previewUrl" | "lies">[] }[];

export const carryUnsent = (): CarriedUnsent => [...all].map(([session, u]) => ({
  session, draft: u.draft, files: u.files.flatMap(({ bytes: _, previewUrl: __, lies: ___, ...f }) => (f.data === undefined ? [] : [f])),
}));

/** What the document before this one held; what is here already stays. */
export function takeUnsent(came: CarriedUnsent): void {
  for (const { session, draft, files } of came) {
    if (all.has(session)) continue;
    keepUnsent(session, { draft, files: files.map((f) => ({
      ...f, id: nextFileId(), bytes: Promise.resolve(f.data!),
      ...(f.mediaType !== undefined ? { previewUrl: URL.createObjectURL(new Blob([f.data as Uint8Array<ArrayBuffer>], { type: f.mediaType })) } : {}),
    })) });
  }
}

/** Each session's box as the app keeps it, as this window last wrote it or took it from there. (The app keeps 200 000 letters of one.) */
const written = new Map<string, string>();
// The app's opaque file IDs distinguish a replacement from the same number of files.
const asKept = (words = "", files: readonly string[] = []): string => JSON.stringify([words.slice(0, 200_000), files]);
export const wroteBox = (session: string, words: string, files: readonly string[]): void => { written.set(session, asKept(words, files)); };

/** What stood in a session's box when its window closed or the app went; words that are there already stay. A box that isn't as this
 *  window left it was written on or sent from another window since (a session's own window): what stands there now is what's shown.
 *  `keeps`: the app keeps boxes at all, so an empty one says something. */
export function bringBack(session: string, box: { words: string; files: number; fileIds?: readonly string[] } | undefined, keeps: boolean): void {
  const now = asKept(box?.words, box?.fileIds);
  // (A pasted picture lies nowhere, so no other window has it: it stays.)
  if (keeps && written.has(session) && (written.get(session) !== now || (box && box.files > 0 && !box.fileIds))) {
    written.set(session, now);
    keepUnsent(session, { draft: box?.words ?? "", files: unsentOf(session).files.filter((f) => f.at === undefined) });
  } else if (box !== undefined && box.words !== "" && !all.has(session)) keepUnsent(session, { draft: box.words });
}

/** The boxes drawn now: each is told when a message of a session's is taken after the box that sent it had gone. */
const drawn = new Set<(session: string) => void>();
export const whenTaken = (fn: (session: string) => void): (() => void) => { drawn.add(fn); return () => void drawn.delete(fn); };
export const tellTaken = (session: string): void => { for (const fn of drawn) fn(session); };

/** The files that stood there, read again where they lie: before any that were attached meanwhile, each once. */
export function bringFiles(session: string, came: readonly { id: string; file: { name: string; data: Uint8Array } }[], typeOf: (name: string, data: Uint8Array) => PictureMediaType | undefined): void {
  const has = unsentOf(session).files, news = came.filter((c) => !has.some((f) => f.at === c.id));
  if (news.length === 0) return;
  keepUnsent(session, { files: [...news.map(({ id, file }): HeldFile => {
    const mediaType = typeOf(file.name, file.data);
    return {
      id: nextFileId(), name: file.name, at: id, data: file.data, bytes: Promise.resolve(file.data),
      ...(mediaType !== undefined ? { mediaType, previewUrl: URL.createObjectURL(new Blob([file.data as Uint8Array<ArrayBuffer>], { type: mediaType })) } : {}),
    };
  }), ...has] });
}

/** Nothing is held any more (tests: one document stands for many windows). */
export function forgetUnsent(): void {
  for (const session of [...all.keys()]) keepUnsent(session, NOTHING);
  written.clear();
}
