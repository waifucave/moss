// What the person wrote and attached and has not sent, by session: it stays with its session while the window goes to another one, or to another page, and
// comes back with it. In this document's memory only; a document that replaces this one is handed it (`useCarried`).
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
export type CarriedUnsent = { session: string; draft: string; files: Omit<HeldFile, "bytes" | "previewUrl">[] }[];

export const carryUnsent = (): CarriedUnsent => [...all].map(([session, u]) => ({
  session, draft: u.draft, files: u.files.flatMap(({ bytes: _, previewUrl: __, ...f }) => (f.data === undefined ? [] : [f])),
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

/** Nothing is held any more (tests: one document stands for many windows). */
export function forgetUnsent(): void {
  for (const session of [...all.keys()]) keepUnsent(session, NOTHING);
}
