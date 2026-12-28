// The only reply diagnostic the two main processes take from their windows. The thrown value, even
// an error's name or stack, can contain the message. Only fixed labels reach the console and the file.
export const REPLY_FAILURE = /^reply: (?:reply|Markdown|formula|table|pictures|card|code) failed \((?:TypeError|RangeError|ReferenceError|SyntaxError|Error|unknown)\)$/;

// A stream can hit the same failure on every word. Keep one report per mounted part, without keeping any text.
const reported = new WeakSet<object>();
const messages = new WeakMap<object, Set<string>>();

/** React normally prints the entire caught value before calling componentDidCatch. Keep that default
 * for other boundaries. The conversation is bundled separately from the layer that creates its root. */
export function onCaughtError(error: unknown, info: { errorBoundary?: object | null | undefined }): void {
  const boundary = info.errorBoundary;
  if (!boundary || !("replyPart" in boundary)) return console.error(error);
  if (reported.has(boundary)) return;
  reported.add(boundary);
  const kind = error instanceof TypeError ? "TypeError" : error instanceof RangeError ? "RangeError"
    : error instanceof ReferenceError ? "ReferenceError" : error instanceof SyntaxError ? "SyntaxError"
    : error instanceof Error ? "Error" : "unknown";
  const line = `reply: ${boundary.replyPart} failed (${kind})`;
  if (!REPLY_FAILURE.test(line)) return;
  const owner = "replyOwner" in boundary ? boundary.replyOwner : undefined;
  if (owner && typeof owner === "object") {
    const seen = messages.get(owner) ?? new Set<string>();
    if (seen.has(line)) return;
    seen.add(line);
    messages.set(owner, seen);
  }
  console.warn(line);
}
