// An explicit picture line in a delegated task. Plain paths and ordinary messages are just
// text. The sender's task, including its picture lines, is what the person approves or edits.
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
import { STAGE_IMAGE_MAX_BYTES, USER_MESSAGE_IMAGES_MAX } from "@waifucave/moss-protocol";
import { sniffImageMediaType } from "../agent/stage-image";
import { upright } from "../agent/upright";
import type { PromptPicture } from "./acp/session";

export const PICTURE_LINE = "For a picture in the working folder, give its full path on a separate line as [Image #1: /path/to/picture.png].";
const marker = /^\[Image #(\d+): ([^\r\n\]]+)\]\r?$/gm;
const supported = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

export async function taskPictures(task: string, root: string, mayRead: (file: string) => boolean): Promise<PromptPicture[]> {
  const pictures: PromptPicture[] = [];
  if (!task.includes("[Image #")) return pictures;
  const folder = await realpath(root).catch(() => undefined);
  if (!folder) return pictures;
  const seen = new Set<number>();
  let room = 16 * 1024 * 1024; // Same base64 budget as the earlier messages carried beside a turn.
  let count = 0;
  for (const match of task.matchAll(marker)) {
    if (++count > USER_MESSAGE_IMAGES_MAX) break;
    const n = Number(match[1]), path = match[2]!;
    if (!Number.isSafeInteger(n) || n < 1 || seen.has(n) || !isAbsolute(path)) continue;
    seen.add(n);
    try {
      const file = await realpath(path);
      const rel = relative(folder, file);
      if (isAbsolute(rel) || rel === ".." || rel.startsWith(".." + sep) || !mayRead(path) || !mayRead(file)) continue;
      const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
      try {
        const info = await handle.stat();
        if (!info.isFile() || !info.size || info.size > STAGE_IMAGE_MAX_BYTES || Math.ceil(info.size / 3) * 4 > room) continue;
        const bytes = Buffer.alloc(info.size);
        let offset = 0;
        while (offset < bytes.length) {
          const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
          if (!bytesRead) break;
          offset += bytesRead;
        }
        const mimeType = sniffImageMediaType(bytes);
        if (offset !== bytes.length || !mimeType || !supported.has(mimeType)) continue;
        const data = Buffer.from(await upright(bytes)).toString("base64");
        if (data.length > room) continue;
        room -= data.length;
        pictures.push({ mimeType, data, path, n });
      } finally { await handle.close(); }
    } catch { /* The original picture line remains in the brief, as before. */ }
  }
  return pictures;
}
