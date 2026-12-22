// The pictures a person attached for the local model. A session's input is text, and a small model told a picture's path says it can't see
// pictures instead of opening it. So the message holds a mark, a name made here that nobody can guess, and the engine's door
// (the agent SDK's `openLocalEngineDoor`) asks here for the picture behind it. Kept in memory: a session on the local model
// starts anew with the engine (`small-session.ts`).
import { randomBytes } from "node:crypto";
import { open } from "node:fs/promises";
import { sniffImageMediaType } from "../agent/stage-image";
import { makePreview } from "../sessions/reply-files";
import { localPictureMark } from "@waifucave/clover-provider-runtime";

/** What the engine reads by itself, on every system. */
const READS: ReadonlySet<string> = new Set(["image/png", "image/jpeg", "image/gif", "image/bmp"]);
/** The largest file handed over as it is. A larger one, and any other kind, goes as a small JPEG where macOS can make one. */
const MAX_BYTES = 16 * 1024 * 1024;
/** The most names kept; the oldest go first. */
const MAX_NAMES = 500;

const paths = new Map<string, string>();

/** The mark that stands for the picture at `path` in a message to the local model. */
export function attachPicture(path: string): string {
  const name = randomBytes(18).toString("base64url");
  paths.set(name, path);
  if (paths.size > MAX_NAMES) paths.delete(paths.keys().next().value!);
  return localPictureMark(name);
}

/** The picture a mark names; undefined: none, gone, or of a kind that can't be shown here. */
export async function attachedPicture(name: string): Promise<{ mediaType: string; data: string } | undefined> {
  const path = paths.get(name);
  if (path === undefined) return undefined;
  const file = await open(path, "r");
  try {
    const size = (await file.stat()).size;
    const head = Buffer.alloc(64);
    const kind = sniffImageMediaType(head.subarray(0, (await file.read(head, 0, head.length, 0)).bytesRead));
    if (kind !== undefined && READS.has(kind) && size <= MAX_BYTES) {
      const bytes = Buffer.alloc(size);
      const { bytesRead } = await file.read(bytes, 0, size, 0);
      return { mediaType: kind, data: bytes.subarray(0, bytesRead).toString("base64") };
    }
  } finally {
    await file.close();
  }
  const small = await makePreview(path);
  return small === undefined ? undefined : { mediaType: "image/jpeg", data: small };
}
