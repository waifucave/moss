import { windowText } from "../window-text";
// Replies to a message: each says in a line which one it answers, and a thread is every message that hangs on the same first one.
import type { Message } from "../../shared/view";

/** Whether the environment keeps what answers a message, and what is reacted to it: it has an id there. */
export const isKept = (m: Message): boolean => m.message !== undefined;

/** What a message says in a line, for the reply that stands under it. */
export function inALine(m: Pick<Message, "text" | "takenBack" | "question"> & { files?: readonly { name: string }[] }): string {
  if (m.takenBack === true) return windowText("moss.bots.dynamic.takenBack");
  if (m.question !== undefined) return m.question.questions[0]?.question ?? "A question";
  const said = m.text.split("\n").map((l) => l.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/^[\s>#-]+|[*_`~]/g, "").trim()).find((l) => l !== "");
  return said ?? m.files?.[0]?.name ?? "A message";
}

/** The line for a bubble that was held, by what it says: its first line. */
export const bubbleLine = (words: string): string | undefined => words.split("\n").map((l) => l.trim()).find((l) => l !== "");

/** Which bubbles of a thread's messages are answered in it, by the engine's id of the message: the one held to be answered now alone, else each one a reply names. */
export function answeredIn(messages: readonly Message[], now?: { message: string; piece: string }): ReadonlyMap<string, ReadonlySet<string>> {
  const out = new Map<string, Set<string>>();
  for (const { message, piece } of now !== undefined ? [now] : messages.flatMap((m) => (m.replyOn !== undefined && m.takenBack !== true ? [m.replyOn] : []))) out.set(message, (out.get(message) ?? new Set()).add(piece));
  return out;
}

/** The line for a message that isn't loaded here, as the environment says how it begins. */
export const beginsWith = (said: NonNullable<Message["replied"]>): string => inALine({ text: said.text, ...(said.files !== undefined ? { files: said.files.map((name) => ({ name })) } : {}), ...(said.takenBack === true ? { takenBack: true } : {}) });

/** The first message of the thread a message is in: the one the environment names, else by what each here answers. */
export function rootOf(id: string, messages: readonly Message[]): string {
  const up = new Map(messages.flatMap((m) => { const to = m.thread ?? m.replyTo; return to !== undefined ? [[m.id, to] as const] : []; }));
  const seen = new Set([id]);
  let at = id;
  for (let to = up.get(at); to !== undefined && !seen.has(to); to = up.get(at)) { seen.add(to); at = to; }
  return at;
}
/** Walk the links once, including replies to replies from before the engine named their root.
 *  Building the entire index for every bubble stalls a long conversation on each keystroke. */
export function threadOf<M extends Message>(root: string, messages: readonly M[]): M[] {
  const children = new Map<string, string[]>();
  for (const m of messages) {
    const parent = m.thread ?? m.replyTo;
    if (parent === undefined) continue;
    const list = children.get(parent);
    if (list) list.push(m.id); else children.set(parent, [m.id]);
  }
  const ids = new Set([root]);
  for (const id of ids) for (const child of children.get(id) ?? []) ids.add(child);
  return messages.filter(m => ids.has(m.id));
}

/** A thread with what of it isn't loaded in the conversation (`whole`, as the environment reads it): what is here is the newer. */
export function wholeThread<M extends Message>(here: readonly M[], whole: readonly M[]): M[] {
  const has = new Set(here.map((m) => m.id)), more = whole.filter((m) => !has.has(m.id));
  return more.length === 0 ? here as M[] : [...here, ...more].sort((a, b) => a.at - b.at || (a.seq ?? 0) - (b.seq ?? 0));
}
