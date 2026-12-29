// The sandboxed preload can read a pasted File only while it has that File. A fresh
// screenshot has no path. Keep the two forms in order and send nothing back to the page
// but what main took (names, ids and thumbnails) or one reason it couldn't take them.
import { USER_SEND_PICTURES_MAX } from "@waifucave/moss-protocol/raster-picture";
/** The most a pasted picture may weigh to be read at all: one too large to send is made smaller in main (attachments.ts). */
export const PASTE_MAX_BYTES = 64 * 1024 * 1024;
/** And all of one paste's together: each is copied whole to main before it is made smaller. */
export const PASTE_ALL_MAX_BYTES = 2 * PASTE_MAX_BYTES;
export type PastedPicture = { name: string; mediaType: "image/png" | "image/jpeg" | "image/webp"; bytes: Uint8Array };
export type Dropped = string | PastedPicture;
export const UNREADABLE = "MOSS couldn't read the attachment. Try pasting it again.";

export async function readDrop(files: readonly File[], pathOf: (file: File) => string): Promise<Dropped[] | { why: string }> {
  const items: Dropped[] = [];
  let pictures = 0, weight = 0;
  for (const file of files) {
    let path = "";
    try { path = pathOf(file); } catch { /* The file may have only bytes. */ }
    if (path) { items.push(path); continue; }
    const mediaType = file.type;
    if (mediaType !== "image/png" && mediaType !== "image/jpeg" && mediaType !== "image/webp") {
      return { why: "MOSS couldn't read this paste. Try a PNG, JPEG or WebP picture." };
    }
    if (++pictures > USER_SEND_PICTURES_MAX) return { why: `Paste up to ${USER_SEND_PICTURES_MAX} pictures at a time.` };
    if (file.size > PASTE_MAX_BYTES) return { why: "This picture is too large to paste. Attach it as a file instead." };
    if ((weight += file.size) > PASTE_ALL_MAX_BYTES) return { why: "Try attaching fewer files at once." };
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (!bytes.length) return { why: UNREADABLE };
      items.push({ name: file.name || "Picture", mediaType, bytes });
    } catch { return { why: UNREADABLE }; }
  }
  return items;
}
