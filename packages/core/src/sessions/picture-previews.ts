// The small previews of a conversation's pictures (`picture_preview`): those the person sent with a message, to a bot too, and those a
// code session's agent read.
// The picture's place in the conversation is recorded at once, by its path, as before; the preview is made after, off the main loop,
// and recorded when it is ready. So nothing waits for one, and a picture none could be made of keeps its name. Made the way a reply's
// pictures are (`makePreview`), a step smaller.
import { closeSync, openSync, readSync } from "node:fs";
import { posix, win32 } from "node:path";
import { PICTURE_PREVIEW_MAX_BYTES, PICTURE_PREVIEW_SIDE } from "@waifucave/moss-protocol";
import { headerDimensions, isPictureName, makePreview } from "./reply-files";

/** The most previews made at one moment: each is a short run of the system's own picture tool. */
export const PREVIEWS_AT_ONCE = 2;

let running = 0;
const waiting: (() => void)[] = [];
/** Runs `make` once fewer than `PREVIEWS_AT_ONCE` run, in the order asked. */
async function inTurn<T>(make: () => Promise<T>): Promise<T> {
  if (running >= PREVIEWS_AT_ONCE) await new Promise<void>((go) => waiting.push(go));
  else running++;
  try {
    return await make();
  } finally {
    const next = waiting.shift();
    if (next === undefined) running--;
    else next();
  }
}

/** A picture file's small preview, or a still of a film, base64 JPEG, or undefined when none can be made (as `makePreview` says). */
export function smallPreview(realPath: string, name?: string): Promise<string | undefined> {
  return inTurn(() => makePreview(realPath, { side: PICTURE_PREVIEW_SIDE, maxBytes: PICTURE_PREVIEW_MAX_BYTES }, name));
}

/** How much of a file its size is read from: a photo's comes after its own small picture. */
export const HEADER_MAX = 256 * 1024;
/** How large a picture is shown, from the head of its file: its size, turned where the photo says it is (EXIF). Undefined where the head
 *  doesn't say. */
export function shownSize(path: string): { width: number; height: number } | undefined {
  let head: Buffer;
  try {
    const fd = openSync(path, "r");
    try {
      const buffer = Buffer.alloc(HEADER_MAX);
      head = buffer.subarray(0, readSync(fd, buffer, 0, HEADER_MAX, 0));
    } finally { closeSync(fd); }
  } catch { return undefined; }
  return shownSizeOf(head);
}
/** The same from the first bytes themselves (`HEADER_MAX` of them are enough). */
export function shownSizeOf(head: Buffer): { width: number; height: number } | undefined {
  const size = headerDimensions(head);
  if (size === undefined || size.width < 1 || size.height < 1 || size.width > 1_000_000 || size.height > 1_000_000) return undefined;
  return lying(head) ? { width: size.height, height: size.width } : size;
}
/** Whether a JPEG's EXIF says it is shown turned by a quarter (orientation 5 to 8). */
function lying(b: Buffer): boolean {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return false;
  for (let at = 2; at + 4 <= b.length && b[at] === 0xff; at += 2 + b.readUInt16BE(at + 2)) {
    if (b[at + 1] === 0xda) return false;
    if (b[at + 1] !== 0xe1 || b.toString("latin1", at + 4, at + 8) !== "Exif") continue;
    const tiff = at + 10, little = b.toString("latin1", tiff, tiff + 2) === "II";
    const u16 = (o: number) => (o + 2 > b.length ? 0 : little ? b.readUInt16LE(o) : b.readUInt16BE(o));
    if (tiff + 8 > b.length) return false;
    const dir = tiff + (little ? b.readUInt32LE(tiff + 4) : b.readUInt32BE(tiff + 4));
    for (let i = 0; i < u16(dir); i++) if (u16(dir + 2 + i * 12) === 0x0112) return u16(dir + 10 + i * 12) >= 5;
    return false;
  }
  return false;
}

/** The last part of a path, whichever system wrote it. */
export function fileNameOf(path: string): string {
  return (path.split(/[\\/]/).filter((p) => p !== "").pop() ?? path).slice(0, 255);
}

const isWhole = (path: string) => posix.isAbsolute(path) || win32.isAbsolute(path);

/** The picture file a call reads, when it is one that reads a picture: a runtime's `Read`, or an agent's call of the kind `read`, by its
 *  own arguments, else by the path in its title ("Read /a/b.png"). Whole paths only. */
export function pictureReadBy(event: { type: string; [key: string]: unknown }): string | undefined {
  let args: unknown;
  let title: string | undefined;
  if (event.type === "agent_tool_call") {
    title = typeof event["title"] === "string" ? event["title"] : undefined;
    if (event["kind"] !== "read" && !/^Read\b/i.test(title ?? "") && event["kind"] !== "Read") return undefined;
    args = event["rawInput"];
  } else if (event.type === "tool_call") {
    if (typeof event["name"] !== "string" || !/^read$/i.test(event["name"])) return undefined;
    try {
      args = JSON.parse(typeof event["argsJson"] === "string" ? event["argsJson"] : "{}");
    } catch {
      return undefined;
    }
  } else return undefined;
  const a = args !== null && typeof args === "object" ? (args as Record<string, unknown>) : {};
  const named = a["file_path"] ?? a["path"] ?? a["abs_path"] ?? /^Read\s+(.+)$/i.exec(title ?? "")?.[1];
  return typeof named === "string" && named.length <= 4_096 && isWhole(named) && isPictureName(fileNameOf(named)) ? named : undefined;
}
