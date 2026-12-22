// What the person copies on one computer and pastes on the other while he controls it (protocol `screen.ts`, "Copy and paste"): cut into lines of the
// control stream on one side, put together on the other. Nothing here is ever logged but its kind and size.
import { SCREEN_CLIP_MAX, SCREEN_CLIP_PART, SCREEN_CLIP_RELAY_MAX, type ScreenClipPart, type ScreenClipType } from "@waifucave/moss-protocol";

/** The watched Mac is taking its time over what was copied there: macOS may be asking, on its screen, whether MOSS Screen may read it. */
export const CLIPBOARD_ASKED = "What you copied isn't here yet. If macOS asks about it on that screen, allow it.";

/** Something copied, whole: its bytes as base64 (text is UTF-8). */
export interface Clip {
  type: ScreenClipType;
  data: string;
}

/** The bytes a base64 text stands for. */
export const clipBytes = (data: string): number => Math.floor((data.length * 3) / 4) - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);

/** Why this can't be sent, in words for the person, or undefined when it can. */
export function clipProblem(type: ScreenClipType, bytes: number, relayed: boolean): string | undefined {
  if (relayed && type === "png") return "Pictures aren't copied while the connection goes through a relay.";
  if (bytes > (relayed ? SCREEN_CLIP_RELAY_MAX : SCREEN_CLIP_MAX)) return `Not copied: that is more than ${relayed ? "256 KB, the most through a relay" : "8 MB"}.`;
  return undefined;
}

export function clipParts(id: number, clip: Clip): ScreenClipPart[] {
  const out: ScreenClipPart[] = [];
  for (let at = 0; at === 0 || at < clip.data.length; at += SCREEN_CLIP_PART) out.push({ id, type: clip.type, data: clip.data.slice(at, at + SCREEN_CLIP_PART), ...(at + SCREEN_CLIP_PART >= clip.data.length ? { last: true as const } : {}) });
  return out;
}

/** Puts parts together. One at a time: a part of another copy drops what was begun; more than the most allowed is dropped whole. */
export class ClipReader {
  private id: number | undefined;
  private parts: string[] = [];
  private length = 0;

  push(part: ScreenClipPart): Clip | undefined {
    if (part.id !== this.id) {
      this.id = part.id;
      this.parts = [];
      this.length = 0;
    }
    this.length += part.data.length;
    if (this.length <= Math.ceil(SCREEN_CLIP_MAX / 3) * 4) this.parts.push(part.data);
    else this.parts = [];
    if (part.last !== true) return undefined;
    const data = this.length > Math.ceil(SCREEN_CLIP_MAX / 3) * 4 ? undefined : this.parts.join("");
    this.id = undefined;
    this.parts = [];
    this.length = 0;
    return data === undefined ? undefined : { type: part.type, data };
  }
}
