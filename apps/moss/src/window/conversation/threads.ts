// Replies to a message: each says in a line which one it answers, and a thread is every message that hangs on the same first one.
import type { Message } from "../../shared/view";

/** What a message says in a line, for the reply that stands under it. */
export function inALine(m: Message): string {
  if (m.takenBack === true) return "A message that was taken back";
  if (m.question !== undefined) return m.question.questions[0]?.question ?? "A question";
  const said = m.text.split("\n").map((l) => l.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/^[\s>#-]+|[*_`~]/g, "").trim()).find((l) => l !== "");
  return said ?? m.files?.[0]?.name ?? "A message";
}

/** The first message of the thread a message is in. */
export function rootOf(id: string, messages: readonly Message[]): string {
  const up = new Map(messages.flatMap((m) => (m.replyTo !== undefined ? [[m.id, m.replyTo] as const] : [])));
  const seen = new Set([id]);
  let at = id;
  for (let to = up.get(at); to !== undefined && !seen.has(to); to = up.get(at)) { seen.add(to); at = to; }
  return at;
}
export const threadOf = <M extends Message>(root: string, messages: readonly M[]): M[] => messages.filter((m) => rootOf(m.id, messages) === root);
