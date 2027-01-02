// What the person picked or dropped for a bot's message, kept by main until it is sent, removed or the window goes away (the window
// holds only names and ids, never a path or bytes). Pure file reads: no Electron here, so it is tested on its own.
//
//  - A PNG, JPEG or WebP (by its first bytes, never its ending) the engine's request can carry goes as a picture; any other file, and a larger picture, goes as a file for
//    the engine to carry (`user.send`'s `files`). A picture that falls to a file for its size comes back with a plain `note`.
//  - All of a message's pictures travel in one request (`fitPictures`): while together they don't fit, the largest goes as its file,
//    and one that was pasted, which has none, is made smaller.
//  - An id leaves when the window says so (`release`: a chip's x, its composer going away, or more kept for other bots' messages than fit), when a send takes it, or, as a floor
//    that never refuses, when the store is over its bound: the OLDEST goes (the window's own bounds, 8 pictures and 10 files in a
//    message, are lower than the store's, so a floor eviction only ever drops what the window already forgot).
import { randomUUID } from "node:crypto";
import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { basename, isAbsolute } from "node:path";
import { STAGE_IMAGE_B64_MAX_LENGTH, STAGE_IMAGE_MAX_BYTES } from "@waifucave/moss-protocol";
import { jpegTurn, rasterType, USER_SEND_PICTURES_MAX, type RasterType } from "@waifucave/moss-protocol/raster-picture";
import { UNREADABLE, type Dropped } from "./dropped";
import { windowText } from "../shared/window-words";

/** What is held in all: a message's files and the next batch, with ten more kept for other bots' messages (the window's own bound); pictures likewise,
 *  with two messages' of them. */
export const HELD_FILES_MAX = 40;
export const HELD_IMAGES_MAX = 3 * USER_SEND_PICTURES_MAX + 20;
/** The most one picture may weigh: what the engine's door takes in one request. */
export const PICTURE_MAX_BYTES = STAGE_IMAGE_MAX_BYTES;

/** `path` is where it was picked from; a pasted one has none. It stays in main. */
export type PickedImage = { name: string; mediaType: "image/png" | "image/jpeg" | "image/webp"; data: string; path?: string };
export type PickedFile = { name: string; path: string };
/** A smaller copy of a picture (`smallerCopy`), or undefined when none can be made. `flat`: as a JPEG whatever it shows through. */
export type Shrink = (bytes: Buffer, flat?: boolean) => Buffer | undefined;

/** A picture made smaller as Electron writes it, keeping what would be missed: one with see-through parts stays a PNG where that fits
 *  (a JPEG has none: they came out black), and a JPEG that says how it lies says so again (`nativeImage` reads and writes no such tag),
 *  by which the engine turns it upright. */
export function smallerCopy(original: Buffer, made: { seeThrough: () => boolean; png: () => Buffer; jpeg: () => Buffer }, flat = false): Buffer {
  if (!flat && made.seeThrough()) {
    const png = made.png();
    if (png.length <= PICTURE_MAX_BYTES) return png;
  }
  const jpeg = made.jpeg(), turn = jpegTurn(original);
  if (turn === 1) return jpeg;
  // The smallest EXIF there is: one entry, the turn (0x0112).
  const tag = Buffer.from([0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, turn, 0, 0, 0, 0, 0, 0]);
  return Buffer.concat([jpeg.subarray(0, 2), tag, jpeg.subarray(2)]);
}
/** A file's picture type by its first bytes, never its name, and its size; undefined for anything that isn't a PNG, JPEG or WebP file. */
function pictureAt(path: string): { mediaType: RasterType; size: number } | undefined {
  try {
    // Looked at before it is opened: a pipe opened for reading would wait.
    const st = statSync(path);
    if (!st.isFile()) return undefined;
    const head = Buffer.alloc(12), fd = openSync(path, "r");
    let read = 0;
    try { read = readSync(fd, head, 0, head.length, 0); } finally { closeSync(fd); }
    const mediaType = rasterType(head.subarray(0, read));
    return mediaType === undefined ? undefined : { mediaType, size: st.size };
  } catch { return undefined; }
}

export interface Taken { id: string; name: string; kind: "image" | "file"; note?: string; /** A small picture of it (a data URL). */ preview?: string }

/** Enough for the current message and the next batch before the window releases the extras. */
export const STORE_FILES_MAX = 20;
export const batchProblem = (count: number): string | undefined =>
  count > STORE_FILES_MAX ? windowText("moss.bots.attach.batchLimit", { limit: STORE_FILES_MAX }) : undefined;
export const STORE_IMAGES_MAX = USER_SEND_PICTURES_MAX + STORE_FILES_MAX;

export class PickedAttachments {
  readonly images = new Map<string, PickedImage>();
  readonly files = new Map<string, PickedFile>();

  /** One path the person chose. `undefined` only for a path that isn't an absolute one. */
  take(path: string): Taken | undefined {
    if (!isAbsolute(path) || path.length > 4096) return undefined;
    const name = basename(path);
    const picture = pictureAt(path);
    let note: string | undefined;
    if (picture !== undefined) {
      let bytes: Buffer | undefined;
      if (picture.size <= PICTURE_MAX_BYTES) {
        try { bytes = readFileSync(path); } catch { bytes = undefined; }
      }
      if (bytes !== undefined && bytes.length <= PICTURE_MAX_BYTES) {
        return this.keepImage({ name, mediaType: picture.mediaType, data: bytes.toString("base64"), path });
      }
      if (picture.size > PICTURE_MAX_BYTES) note = windowText("moss.bots.attach.asFile", { name });
    }
    const id = randomUUID();
    this.files.set(id, { name, path });
    while (this.files.size > HELD_FILES_MAX) this.files.delete(this.files.keys().next().value!);
    return { id, name, kind: "file", ...(note === undefined ? {} : { note }) };
  }

  private keepImage(image: PickedImage): Taken {
    const id = randomUUID();
    this.images.set(id, image);
    while (this.images.size > HELD_IMAGES_MAX) this.images.delete(this.images.keys().next().value!);
    return { id, name: image.name, kind: "image" };
  }

  async takeDrop(items: readonly Dropped[], small: (path: string) => Promise<string | undefined>, thumbnail: (bytes: Buffer) => string | undefined, shrink: Shrink = () => undefined): Promise<Taken[] | { why: string }> {
    const why = batchProblem(items.length);
    if (why) return { why };
    const got: Taken[] = [];
    const refuse = (why: string) => { this.release(got.map((t) => t.id)); return { why }; };
    for (const item of items) {
      if (typeof item === "string") {
        const taken = await this.takeShown(item, small);
        if (!taken) return refuse(UNREADABLE);
        got.push(taken);
      } else {
        let bytes: Buffer = Buffer.from(item.bytes), mediaType = item.mediaType;
        if (bytes.length > PICTURE_MAX_BYTES) {
          const smaller = shrink(bytes);
          if (smaller === undefined || smaller.length > PICTURE_MAX_BYTES) return refuse("This picture is too large to paste. Try a smaller picture.");
          bytes = smaller; mediaType = rasterType(smaller) ?? "image/jpeg";
        }
        const preview = thumbnail(bytes);
        if (preview === undefined) return refuse("MOSS couldn't read this picture. Try another copy.");
        got.push({ ...this.keepImage({ name: item.name, mediaType, data: bytes.toString("base64") }), preview });
      }
    }
    return got;
  }

  /** The same, with a small picture of one that goes as a picture. `small` makes it (Electron's, in main); none made is none shown. */
  async takeShown(path: string, small: (path: string) => Promise<string | undefined>): Promise<Taken | undefined> {
    const taken = this.take(path);
    if (taken?.kind !== "image") return taken;
    const preview = await small(path).catch(() => undefined);
    return preview === undefined ? taken : { ...taken, preview };
  }

  /** The window dropped these ids (a chip's x, or its composer going away). */
  release(ids: readonly string[]): void {
    for (const id of ids) {
      this.images.delete(id);
      this.files.delete(id);
    }
  }
}

/** One message's pictures made to fit the one request they travel in, beside its words. While together they don't, the largest goes another way: one
 *  with a file of its own as that file (the bot opens it, whole), a pasted one smaller. `room`: how many more files the message
 *  takes. Undefined when they can't be made to fit. A see-through one kept as a PNG that still doesn't fit goes as a JPEG after all. */
export function fitPictures(images: readonly PickedImage[], room: number, shrink: Shrink, words = ""): { images: PickedImage[]; files: PickedFile[] } | undefined {
  const kept = [...images], files: PickedFile[] = [], made = new Set<PickedImage>();
  while (kept.length > 0 && kept.reduce((n, i) => n + i.data.length, Buffer.byteLength(words)) > STAGE_IMAGE_B64_MAX_LENGTH) {
    let at = -1;
    const largest = (can: (image: PickedImage) => boolean): void => kept.forEach((image, i) => {
      if (can(image) && (at < 0 || image.data.length > kept[at]!.data.length)) at = i;
    });
    largest((image) => (image.path !== undefined ? files.length < room : !made.has(image)));
    const flat = at < 0;
    if (flat) largest((image) => made.has(image) && image.mediaType === "image/png");
    const big = kept[at];
    if (big === undefined) return undefined;
    if (big.path !== undefined) {
      kept.splice(at, 1);
      files.push({ name: big.name, path: big.path });
      continue;
    }
    const smaller = shrink(Buffer.from(big.data, "base64"), flat);
    if (smaller === undefined) return undefined;
    const next: PickedImage = { name: big.name, mediaType: rasterType(smaller) ?? "image/jpeg", data: smaller.toString("base64") };
    made.add(next);
    kept[at] = next;
  }
  return { images: kept, files };
}
