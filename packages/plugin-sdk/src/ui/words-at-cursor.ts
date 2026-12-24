// "Put these words where the cursor is": what a box the person writes in hands the buttons plugins add to it (`insert`, the `composer.action` spot), so that
// a dictation, a snippet or a picked name lands as if he had typed it there. Nothing of his is replaced, and nothing is sent.
import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from "react";

/** Languages written without spaces between words. */
const NO_SPACES = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const OPENS = /[\s([{<"'“‘«/\\@#$_-]$/u;
const CLOSES = /^[\s)\]}>.,;:!?…%"'”’»/\\_-]/u;

/** `value` with `words` at `at`, a space on each side where the words around it need one, and where the cursor is then: right after the words. */
export function placeWords(value: string, at: number, words: string): { value: string; at: number } {
  if (words === "") return { value, at };
  const before = value.slice(0, at), after = value.slice(at);
  const together = (a: string, b: string): boolean => NO_SPACES.test(a) && NO_SPACES.test(b);
  const lead = before === "" || OPENS.test(before) || CLOSES.test(words) || together(before.slice(-1), words.slice(0, 1)) ? "" : " ";
  const tail = after === "" || CLOSES.test(after) || OPENS.test(words) || together(words.slice(-1), after.slice(0, 1)) ? "" : " ";
  const head = before + lead + words;
  return { value: head + tail + after, at: head.length };
}

/** `insert(words)` for a text box: at its cursor (after what is selected), or at its end when the person hasn't been in it; the cursor then stands after
 *  the words. With no words it only puts the cursor into the box. */
export function useWordsAtCursor(field: RefObject<HTMLTextAreaElement | null>, value: string, onChange: (value: string) => void): (words: string) => void {
  // The newest of both, so two calls before the next drawing add up and `insert` stays the same function.
  const now = useRef({ value, onChange });
  const drawn = useRef(value);
  if (drawn.current !== value) now.current.value = value;
  drawn.current = value;
  now.current.onChange = onChange;
  const next = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    const el = field.current;
    if (next.current === undefined || el === null || el.value !== now.current.value) return;
    el.setSelectionRange(next.current, next.current);
    next.current = undefined;
  }, [field, value]);
  return useCallback((words: string) => {
    const el = field.current;
    if (el === null) return;
    const inIt = el.ownerDocument.activeElement === el;
    const text = now.current.value;
    // A box nobody has been in has its cursor at the start, which nobody chose.
    const at = next.current ?? (inIt || el.selectionEnd > 0 ? Math.min(el.selectionEnd, text.length) : text.length);
    if (!inIt) el.focus();
    if (words === "") return void el.setSelectionRange(at, at);
    const placed = placeWords(text, at, words);
    now.current.value = placed.value;
    next.current = placed.at;
    now.current.onChange(placed.value);
  }, [field]);
}

/** The newest words `useFill` has put in a box. */
let filled = 0;

/** Words the window puts into a box (a message to write anew), once for each `n`, which only grows. What the person wrote there stays, after them. */
export function useFill(fill: { text: string; n: number } | undefined, set: (next: (was: string) => string) => void): void {
  const put = useRef(set);
  put.current = set;
  useEffect(() => {
    if (fill === undefined || fill.n <= filled) return;
    filled = fill.n;
    put.current((was) => (was.trim() === "" ? fill.text : `${fill.text}\n\n${was}`));
  }, [fill?.n]); // eslint-disable-line react-hooks/exhaustive-deps
}
