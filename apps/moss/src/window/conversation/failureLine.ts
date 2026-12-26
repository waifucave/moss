import type { Message } from "../../shared/view";

type Line = Message & { key?: string };
const made = new WeakMap<Line, { why: Line; line: Line }>();

/** A turn that failed says it in one line: why, with Try again beside it. The engine sends the reason first and the turn's end after it;
 *  the end's own plain sentence stays only where no reason came. The line keeps the reason's place, and is the same object while both stay. */
export function oneFailureLine<M extends Line>(messages: M[]): M[] {
  if (!messages.some((m, i) => m.failed === true && messages[i - 1]?.why === true)) return messages;
  const out: M[] = [];
  for (const m of messages) {
    const why = out.at(-1);
    if (m.failed !== true || why?.why !== true) { out.push(m); continue; }
    const was = made.get(m);
    const line = was?.why === why ? was.line : { ...m, text: why.text, key: why.key ?? why.id, ...(why.recovery ? { recovery: why.recovery } : {}) };
    if (was?.why !== why) made.set(m, { why, line });
    out[out.length - 1] = line as M;
  }
  return out;
}
