// How an app's sealed page draws a device's add card (`device-add`, `addCardWordsOf` in devices.ts): the four words large and
// numbered, one to a line, under one question, with the other device's name and kind in view without opening anything. The words come
// only from the card's own `what` text, on the sealed page the engine's card opens; no field, event or result carries them anywhere else.
// Pure and shared by both apps' pages (each draws it in its own `.own` card), so the two read the same.
import { ADD_CARD_ROW_LABELS, addCardWordsOf } from "./devices";
import { cutText, sealedEscape } from "./visible-text";

/** The question over the words (the phone's own: "Do these four words match the ones on <device>?"). The other device's name is drawn in an
 *  element of its own (isolated for direction, escaped as a name), so nothing in a name can close or continue the engine's sentence. */
export const PAIR_ASK_LEAD = "Do these four words match the ones on ";
export const PAIR_ASK_TAIL = "?";
/** The line under the words. */
export const PAIR_NOTE_TEXT = "Add it only if all four are the same.";
/** The row's label for the computer the device would join. */
export const PAIR_JOINS_TEXT = "It would join";

/** What an add card says of the other device: its name, what it says it is, and the computer it would join (the engine's own rows, by label). */
export interface PairDevice { name: string; kind: string; joins?: string }

/** The add card's rows, read by their labels; `undefined` unless the name and the kind are both there as the engine writes them. */
export function pairDeviceOf(detail: unknown): PairDevice | undefined {
  const d = detail as { type?: unknown; rows?: unknown } | undefined;
  if (d === undefined || d === null || d.type !== "rows" || !Array.isArray(d.rows)) return undefined;
  const rows = d.rows as { label?: unknown; value?: unknown }[];
  const get = (label: string): string | undefined => {
    const r = rows.find((x) => x.label === label);
    return typeof r?.value === "string" ? r.value : undefined;
  };
  const name = get(ADD_CARD_ROW_LABELS.name);
  const kind = get(ADD_CARD_ROW_LABELS.kind);
  const joins = get(ADD_CARD_ROW_LABELS.joins);
  return name === undefined || kind === undefined ? undefined : { name, kind, ...(joins !== undefined ? { joins } : {}) };
}

/** The four words and the device of an add card's fields, or `undefined` for any other card (it keeps the card's ordinary page). */
export function pairCardOf(fields: Readonly<Record<string, unknown>>): { words: readonly string[]; device: PairDevice } | undefined {
  const what = fields.what as { type?: unknown; text?: unknown } | undefined;
  const words = what?.type === "text" ? addCardWordsOf(what.text) : undefined;
  const device = pairDeviceOf(fields.detail);
  return words === undefined || device === undefined ? undefined : { words, device };
}

/** The words' block: `escape` is the page's one text rule (`sealedEscape`) and `esc` its HTML escape. */
export function pairWordsHtml(input: { words: readonly string[]; device: PairDevice; escape: (text: string, name?: boolean) => string; esc: (text: string) => string; /** The words around them in the window's language. */ word?: (text: string) => string }): string {
  const { escape, esc, word = (t: string) => t } = input;
  const text = (t: string): string => esc(escape(t));
  const name = (t: string): string => `<bdi>${esc(escape(t, true))}</bdi>`;
  const words = input.words.map((w, i) => `<li class="pair-word"><span class="pair-n" aria-hidden="true">${i + 1}</span><span class="pair-w">${text(w)}</span></li>`).join("");
  const joins = input.device.joins === undefined ? "" : `<p class="pair-joins">${esc(word(PAIR_JOINS_TEXT))} ${name(input.device.joins)}</p>`;
  // One sentence for whoever translates it, with the name wherever that language puts it.
  const [lead = "", tail = ""] = word(`${PAIR_ASK_LEAD}{name}${PAIR_ASK_TAIL}`).split("{name}");
  return `<section class="pair" data-pair="words">
<p class="pair-ask">${esc(lead)}<span class="pair-name">${name(input.device.name)}</span>${esc(tail)}</p>
<p class="pair-device"><span class="pair-kind">${text(input.device.kind)}</span></p>
<ol class="pair-words" aria-label="${esc(word("The four words"))}">${words}</ol>
<p class="pair-note">${esc(word(PAIR_NOTE_TEXT))}</p>
${joins}
</section>`;
}

/** The words' look, in the page's own tokens (`--seal-*`, the card's own `--moss-card-*`). */
export const PAIR_WORDS_CSS = `
.pair { margin: 0 0 10px }
.pair-ask { margin: 0 0 6px; font-weight: 600; font-size: 1.07em }
.pair-device { margin: 0 0 10px }
.pair-name { font-weight: 600 }
.pair-kind { color: var(--seal-muted); font-size: 0.92em }
.pair-words { list-style: none; margin: 0 0 10px; padding: 0; display: flex; flex-direction: column; gap: 6px }
.pair-word { display: flex; align-items: baseline; gap: 12px; padding: 8px 14px; border-radius: 10px; background: color-mix(in srgb, var(--moss-card-text, var(--seal-text)) 8%, transparent) }
.pair-n { flex: none; width: 1.4em; color: var(--seal-muted); font-size: 0.85em; font-variant-numeric: tabular-nums }
.pair-w { font-size: 1.55em; font-weight: 600; line-height: 1.2; letter-spacing: 0.01em }
.pair-note { margin: 0 0 4px; color: var(--seal-muted); font-size: 0.92em }
.pair-joins { margin: 0; color: var(--seal-muted); font-size: 0.85em }
`;

/** The one line a system notification carries when the window could not be brought forward for a device's add card: who wants to join and what to do.
 *  Never the words (the card's frame alone draws them); the name is the one the pairing checked, escaped as a name. `undefined` for any other card. */
export function pairJoinNotice(fields: Readonly<Record<string, unknown>>, words?: (name: string) => { title: string; body: string }): { title: string; body: string } | undefined {
  const pair = pairCardOf(fields);
  if (pair === undefined) return undefined;
  const name = sealedEscape(cutText(pair.device.name, 63), true);
  return words?.(name) ?? { title: `${name} wants to join`, body: "Compare the words: open MOSS to answer." };
}
