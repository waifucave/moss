// What a part's place says while the part itself isn't in it: that it is being prepared (MOSS builds a plugin's page once, after its OK, and the document
// loads again by itself when that is done), or that it couldn't start. A place for a button or a line has no room for a sentence and stays empty meanwhile.
import { kitText } from "../../../../packages/plugin-sdk/src/ui/kit-text";
import { tokenStyle } from "@waifucave/moss-plugin-sdk/ui";
import type { MountInfo } from "@waifucave/moss-plugin-sdk/ui/bridge";

/** The spots where a part is a button, a line or a figure of its own. */
const NO_ROOM: ReadonlySet<string> = new Set(["composer.action", "conversation.message.extra", "page.bar", "session.corner", "status", "app.surface", "app.background"]);

/** Puts one plain sentence in the document, in the colours around it, and tells the frame's height, again whenever it changes: a place that had no room in
 *  the window yet, or another width, when the sentence was put there. The part's own height is told by what draws it. */
export function sayInPlace(root: HTMLElement, text: string | undefined, o: { info?: Pick<MountInfo, "spot" | "tokens"> | undefined; reportSize?: ((height: number) => void) | undefined }): void {
  for (const [k, v] of Object.entries(tokenStyle(o.info?.tokens ?? {}))) root.style.setProperty(k, v);
  const line = root.ownerDocument.createElement(text === undefined ? "span" : "p");
  if (text !== undefined) {
    line.className = "moss-part-missing";
    line.setAttribute("role", "status");
    line.textContent = text;
  } else line.hidden = true;
  root.replaceChildren(line);
  const report = o.reportSize;
  if (report === undefined) return;
  let told = Math.ceil(line.getBoundingClientRect().height);
  report(told);
  if (text === undefined || typeof ResizeObserver === "undefined") return;
  const changes = new ResizeObserver(() => {
    if (!line.isConnected) return changes.disconnect();
    const height = Math.ceil(line.getBoundingClientRect().height);
    if (height !== told) report((told = height));
  });
  changes.observe(line);
}

/** The place of a part whose page is still being built. */
export function sayPreparing(root: HTMLElement, info: Pick<MountInfo, "spot" | "tokens">, reportSize: (height: number) => void): void {
  sayInPlace(root, NO_ROOM.has(info.spot) ? undefined : kitText("moss.kit.part.preparing"), { info, reportSize });
}
