// The pictures of one message stand in one row, however they came: a message sent with files is an event for its words and one for every ten
// files (`reply_files` with the message's id), and until 2026-12-27 a bot could name its pictures in a `photos` block of its words. Only how
// they are drawn: old conversations show it too. The phones hold the same rules (`PhotoRows.swift`, `PhotoRows.kt`).
import { parseBasicReply, type Photo } from "../../shared/basic-reply";
import type { Attachment, Message } from "../../shared/view";

/** A message as it is drawn. `below`: its `photos` blocks only name the pictures that stand under it. */
export type InRows = Message & { below?: true };

/** The `photos` blocks of a message's words, in order. */
export function photoBlocks(text: string): Photo[][] {
  if (!text.includes("moss-bot")) return [];
  return [...text.matchAll(/^```moss-bot[ \t]*\r?\n([\s\S]*?)^```[ \t]*\r?$/gm)].flatMap((m) => { const part = parseBasicReply(m[1]!); return part?.type === "photos" ? [part.items] : []; });
}

const isPicture = (f: Attachment): boolean => f.kind === "image";
const keyOf = (f: Attachment): string => `${f.seq}:${f.n}`;
const isFiles = (m: Message): boolean => m.from === "bot" && m.message !== undefined && m.text === "" && m.files !== undefined && m.takenBack !== true;

/** A block's pictures with its titles, and after those of the last block the message's other ones: they are one row. One that isn't there keeps its place. */
export function blockRow(blocks: readonly Photo[][], at: number, files: readonly Attachment[]): Attachment[] {
  const pictures = files.filter(isPicture), named = new Set(blocks.flat().map((p) => p.file));
  const row = (blocks[at] ?? []).map((p): Attachment => {
    const file: Attachment = pictures.find((f) => f.n === p.file) ?? { name: "", kind: "image", state: "missing" };
    return { ...file, ...(p.title !== undefined ? { title: p.title } : {}), ...(p.caption !== undefined ? { caption: p.caption } : {}) };
  });
  return at === blocks.length - 1 ? [...row, ...pictures.filter((f) => f.n === undefined || !named.has(f.n))] : row;
}

/** The same row is the same object each time: a message that comes draws no other one again. */
const drawn = new WeakMap<Message, { of: readonly Message[]; now: InRows }>();
function same<M extends Message>(m: M, of: readonly Message[], make: () => M): M {
  const was = drawn.get(m);
  if (was !== undefined && was.of.length === of.length && was.of.every((x, i) => x === of[i])) return was.now as M;
  const now = make();
  drawn.set(m, { of, now });
  return now;
}

/** The conversation with each message's pictures in the first of its files events, under the titles its words give them. Other files stay where they came. */
export function withPhotoRows<M extends InRows>(messages: readonly M[]): M[] {
  const sent = new Map<string, M[]>();
  for (const m of messages) if (isFiles(m) && m.files!.some(isPicture)) sent.set(m.message!, [...(sent.get(m.message!) ?? []), m]);
  if (sent.size === 0) return messages as M[];
  const words = new Map(messages.flatMap((m) => (m.from === "bot" && m.message !== undefined && m.text.includes("moss-bot") && sent.has(m.message) ? [[m.message, m] as const] : [])));
  const names = (m: M | undefined): boolean => m !== undefined && !m.files?.some(isPicture) && photoBlocks(m.text).length > 0;
  return messages.flatMap((m): M[] => {
    const all = m.message === undefined ? undefined : sent.get(m.message);
    if (all === undefined) return [m];
    const said = words.get(m.message!), named = names(said);
    if (m === said) return named ? [same(m, [], () => ({ ...m, below: true }))] : [m];
    if (m === all[0]) {
      if (all.length === 1 && !named) return [m];
      return [same(m, named ? [...all, said!] : all, () => {
        const seen = new Set<string>();
        const pictures = all.flatMap((x) => x.files!.filter((f) => isPicture(f) && !seen.has(keyOf(f)) && seen.add(keyOf(f)) !== undefined));
        const says = named ? photoBlocks(said!.text).flat() : [];
        // Its numbers count the message's pictures.
        const titled = pictures.map((f, i) => { const p = says.find((x) => x.file === i + 1); return p === undefined || f.title !== undefined || f.caption !== undefined ? f : { ...f, ...(p.title !== undefined ? { title: p.title } : {}), ...(p.caption !== undefined ? { caption: p.caption } : {}) }; });
        return { ...m, files: [...titled, ...m.files!.filter((f) => !isPicture(f))] };
      })];
    }
    if (!all.includes(m)) return [m];
    const rest = m.files!.filter((f) => !isPicture(f));
    return rest.length === 0 ? [] : [same(m, [], () => ({ ...m, files: rest }))];
  });
}
