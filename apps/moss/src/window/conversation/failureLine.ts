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
    if (m.failed !== true || m.why === true || why?.why !== true) { out.push(m); continue; }
    const was = made.get(m);
    const line = was?.why === why ? was.line : { ...m, ...why, failed: true as const, key: why.key ?? why.id };
    if (was?.why !== why) made.set(m, { why, line });
    out[out.length - 1] = line as M;
  }
  return out;
}

/** The cards of a bot's chat, a failure and warnings alike: any message after one, the bot's or the person's, takes it away, and of each kind only the newest stands. */
export function standingCards<M extends Line>(all: M[]): M[] {
  if (!all.some((m) => m.failed || m.why || m.warning !== undefined)) return all;
  const said = all.findLastIndex((m) => m.from === "user" || m.from === "bot");
  // A delivery or continuity note can fall between the reason and the generic end.
  const last = all.findLast((m, i) => i > said && m.why) ?? all.findLast((m, i) => i > said && m.failed);
  return all.filter((m, i) => m.warning !== undefined ? i > said && !all.slice(i + 1).some((n) => n.warning === m.warning) : !(m.failed || m.why) || m === last);
}
