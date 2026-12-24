// The small previews of a conversation's pictures (`picture_preview`): those the person sent with a message, to a bot too, and those a
// code session's agent read.
// The picture's place in the conversation is recorded at once, by its path, as before; the preview is made after, off the main loop,
// and recorded when it is ready. So nothing waits for one, and a picture none could be made of keeps its name. Made the way a reply's
// pictures are (`makePreview`), a step smaller.
import { posix, win32 } from "node:path";
import { PICTURE_PREVIEW_MAX_BYTES, PICTURE_PREVIEW_SIDE } from "@waifucave/moss-protocol";
import { isPictureName, makePreview } from "./reply-files";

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

/** A picture file's small preview, base64 JPEG, or undefined when none can be made (as `makePreview` says). */
export function smallPreview(realPath: string): Promise<string | undefined> {
  return inTurn(() => makePreview(realPath, { side: PICTURE_PREVIEW_SIDE, maxBytes: PICTURE_PREVIEW_MAX_BYTES }));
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
