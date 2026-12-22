// What the person pastes while he controls a computer (protocol `screen.ts`, "Copy and paste"), taken from his own paste event and cut into lines.
import type { ScreenViewerClip } from "@waifucave/moss-protocol";

/** The protocol's `SCREEN_CLIP_PART`, `SCREEN_CLIP_MAX` and `SCREEN_CLIP_RELAY_MAX` (a page takes no code from the protocol package). */
export const CLIP_PART = 24_000;
export const CLIP_MAX = 8 * 1024 * 1024;
export const CLIP_RELAY_MAX = 256 * 1024;

/** What a paste brought: text, a picture, or files, which don't go this way. */
export type Pasted = { text: string } | { picture: Blob } | { files: true } | undefined;

/** A paste event's content. Text wins over a picture (a program that copies both means the text); a picture that isn't PNG is none. */
export function pastedOf(data: Pick<DataTransfer, "getData" | "files"> | null | undefined): Pasted {
  if (data === null || data === undefined) return undefined;
  const files = [...data.files];
  const picture = files.length === 1 ? files.find((f) => f.type === "image/png") : undefined;
  if (files.length > 0 && picture === undefined) return { files: true };
  const text = data.getData("text/plain");
  if (text !== "") return { text };
  return picture === undefined ? undefined : { picture };
}

/** Why this isn't pasted there, for the person, or undefined when it is. */
export function pasteProblem(type: "text" | "png", bytes: number, relayed: boolean): string | undefined {
  if (relayed && type === "png") return "Pictures aren't pasted while the connection goes through a relay.";
  if (bytes > (relayed ? CLIP_RELAY_MAX : CLIP_MAX)) return `Not pasted: that is more than ${relayed ? "256 KB, the most through a relay" : "8 MB"}.`;
  return undefined;
}

export function clipLines(id: number, type: "text" | "png", bytes: Uint8Array): ScreenViewerClip[] {
  const out: ScreenViewerClip[] = [];
  const step = (CLIP_PART / 4) * 3;
  for (let at = 0; at === 0 || at < bytes.byteLength; at += step) {
    let raw = "";
    for (const b of bytes.subarray(at, at + step)) raw += String.fromCharCode(b);
    out.push({ kind: "clip", id, type, data: btoa(raw), ...(at + step >= bytes.byteLength ? { last: true as const } : {}) });
  }
  return out;
}
