// What the person picked or dropped for the composer, kept by main until it is sent, removed or its composer goes away (the window
// holds only names and ids, never a path or bytes). Pure file reads: no Electron here, so it is tested on its own.
//
//  - A PNG, JPEG or WebP up to 10 MB goes as a picture; any other file, and a picture over 10 MB, goes as a file for the engine to
//    carry (`user.send`'s `files`). A picture that falls to a file for its size comes back with a plain `note`.
//  - An id leaves when the window says so (`release`: a chip's x, or its composer going away), when a send takes it, or, as a floor
//    that never refuses, when the store is over its bound: the OLDEST goes (the window's own bounds, 8 pictures and 10 files in a
//    message, are lower than the store's, so a floor eviction only ever drops what the window already forgot).
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, extname, isAbsolute } from "node:path";
import { STAGE_IMAGE_MAX_BYTES } from "@waifucave/moss-protocol";
import { USER_SEND_PICTURES_MAX } from "@waifucave/moss-protocol/raster-picture";
import { PICTURE_MAX_BYTES, UNREADABLE, type Dropped } from "./dropped";
export { PICTURE_MAX_BYTES } from "./dropped";

export type PickedImage = { name: string; mediaType: "image/png" | "image/jpeg" | "image/webp"; data: string };
export type PickedFile = { name: string; path: string };
export interface Taken { id: string; name: string; kind: "image" | "file"; note?: string; /** A small picture of it (a data URL). */ preview?: string }

/** Enough for the current message and the next batch before the window releases the extras. */
export const STORE_FILES_MAX = 20;
export const STORE_IMAGES_MAX = USER_SEND_PICTURES_MAX + STORE_FILES_MAX;

export class PickedAttachments {
  readonly images = new Map<string, PickedImage>();
  readonly files = new Map<string, PickedFile>();

  /** One path the person chose. `undefined` only for a path that isn't an absolute one. */
  take(path: string): Taken | undefined {
    if (!isAbsolute(path) || path.length > 4096) return undefined;
    const name = basename(path);
    const ext = extname(path).toLowerCase();
    const mediaType = ext === ".png" ? "image/png" as const : ext === ".webp" ? "image/webp" as const : ext === ".jpg" || ext === ".jpeg" ? "image/jpeg" as const : undefined;
    let note: string | undefined;
    if (mediaType !== undefined) {
      let bytes: Buffer | undefined;
      try { bytes = readFileSync(path); } catch { bytes = undefined; }
      if (bytes !== undefined && bytes.length <= PICTURE_MAX_BYTES) {
        return this.keepImage({ name, mediaType, data: bytes.toString("base64") });
      }
      if (bytes !== undefined) note = `“${name}” is over 10 MB, so it goes as a file, not as a picture.`;
    }
    const id = randomUUID();
    this.files.set(id, { name, path });
    while (this.files.size > STORE_FILES_MAX) this.files.delete(this.files.keys().next().value!);
    return { id, name, kind: "file", ...(note === undefined ? {} : { note }) };
  }

  private keepImage(image: PickedImage): Taken {
    const id = randomUUID();
    this.images.set(id, image);
    while (this.images.size > STORE_IMAGES_MAX) this.images.delete(this.images.keys().next().value!);
    return { id, name: image.name, kind: "image" };
  }

  async takeDrop(items: readonly Dropped[], small: (path: string) => Promise<string | undefined>, thumbnail: (bytes: Buffer) => string | undefined): Promise<Taken[] | { why: string }> {
    if (items.length > STORE_FILES_MAX) return { why: "Try attaching fewer files at once." };
    const got: Taken[] = [];
    const refuse = (why: string) => { this.release(got.map((t) => t.id)); return { why }; };
    for (const item of items) {
      if (typeof item === "string") {
        const taken = await this.takeShown(item, small);
        if (!taken) return refuse(UNREADABLE);
        got.push(taken);
      } else {
        if (item.bytes.length > STAGE_IMAGE_MAX_BYTES) return refuse("This picture is too large to paste. Try a smaller picture.");
        const bytes = Buffer.from(item.bytes);
        const preview = thumbnail(bytes);
        if (preview === undefined) return refuse("MOSS couldn't read this picture. Try another copy.");
        got.push({ ...this.keepImage({ name: item.name, mediaType: item.mediaType, data: bytes.toString("base64") }), preview });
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
