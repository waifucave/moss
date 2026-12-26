// A conversation cut into blocks that stay as they are while new messages come: only the block something changed in is rendered and
// laid out again, so a message costs the same however long the conversation is. A block keeps its first row's key, and with it its
// element, when messages come after it or before it. The iPhone's `ConversationRows.swift` holds the same rule.
export const BLOCK = 24;

export interface Row { id: string; key?: string; from: string; text: string }
export interface RowBlock<M> {
  /** Its first row's key. */
  key: string;
  /** Where it begins in the conversation. */
  at: number;
  rows: readonly M[];
  /** The message before its first one, for whether a time stands over the first. */
  before?: M;
  /** The message after its last one. */
  after?: M;
  /** What the person says next after its last message (the option of a choice they took). */
  said?: string;
  /** A message in it holds something to press or to draw: a turn that starts or ends reaches it. */
  draws: boolean;
}

/** A reply's component is a fenced block. */
export const draws = (m: Row): boolean => m.text.includes("```");

const keyOf = (m: Row): string => m.key ?? m.id;

/** `before`: the blocks of the last render, handed back as they are where nothing changed. `cut`: a row that begins a block whatever its place. */
export function rowBlocks<M extends Row>(rows: readonly M[], before: readonly RowBlock<M>[], cut?: number): readonly RowBlock<M>[] {
  const known = new Map(before.map((b) => [b.key, b]));
  const cuts: number[] = [];
  rows.forEach((m, i) => { if (known.has(keyOf(m)) || i === cut) cuts.push(i); });
  const first = cuts[0] ?? rows.length, early: number[] = [];
  for (let i = 0; i < first; i += BLOCK) early.push(i);
  cuts.unshift(...early);
  while (cuts.length > 0 && rows.length - cuts.at(-1)! > BLOCK) cuts.push(cuts.at(-1)! + BLOCK);
  const out: RowBlock<M>[] = [];
  let said: string | undefined;
  for (let n = cuts.length - 1; n >= 0; n--) {
    const at = cuts[n]!, end = cuts[n + 1] ?? rows.length, key = keyOf(rows[at]!), after = rows[end], prev = rows[at - 1], old = known.get(key);
    const same = old !== undefined && old.rows.length === end - at && old.after === after && old.before === prev && old.said === said && old.at === at && old.rows.every((m, i) => m === rows[at + i]);
    out.push(same ? old : { key, at, rows: rows.slice(at, end), draws: rows.slice(at, end).some(draws), ...(prev !== undefined ? { before: prev } : {}), ...(after !== undefined ? { after } : {}), ...(said !== undefined ? { said } : {}) });
    for (let i = at; i < end; i++) if (rows[i]!.from === "user") { said = rows[i]!.text; break; }
  }
  return out.reverse();
}
