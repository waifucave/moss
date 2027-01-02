// Writing to the clipboard, for the `ui` session's frames: the app's own parts (layer `moss`) may, at a person's press,
// text and what a Copy button puts there. A plugin's own layer may not, and nobody may read (`clipboard-read` is another
// permission, refused with every other). The other half is the frame's `allow` (core/root.ts): Chromium wants both.
import { pluginLayerOf } from "./microphone";

/** Chromium's name for a page writing text (and the other sanitized kinds) to the clipboard. */
export const CLIPBOARD_WRITE = "clipboard-sanitized-write";
/** How long after a person's click or key in a window a write may still come: a `/copy` reads the chat first. */
export const COPY_PRESS_MS = 5_000;

/** When each window last saw a person's press: a mouse down or release, a key down, or a pick in the app's own native
 *  menu. Reading it spends nothing: the send and menu gates keep their own records of the same press. */
export class CopyPresses {
  private readonly at = new Map<number, number>();
  constructor(private readonly now: () => number = Date.now) {}
  input(windowId: number): void {
    this.at.set(windowId, this.now());
  }
  recent(windowId: number): boolean {
    const at = this.at.get(windowId);
    return at !== undefined && this.now() - at <= COPY_PRESS_MS;
  }
}

/** Yes only for the write, from a frame of the app's own layer, in a window a person has just pressed in. */
export function clipboardWriteAllowed(q: { permission: string; requestingUrl: string | undefined; windowId: number | undefined }, layerScheme: string, presses: CopyPresses): boolean {
  if (q.permission !== CLIPBOARD_WRITE || q.windowId === undefined || q.requestingUrl === undefined) return false;
  return pluginLayerOf(q.requestingUrl, layerScheme) === "moss" && presses.recent(q.windowId);
}
