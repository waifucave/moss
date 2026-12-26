// An optional last line of the suggested messages job. A sign in the prose calls for a judgement, never a reminder by itself.
import type { SessionView } from "@waifucave/moss-protocol";

type Question = NonNullable<SessionView["inputQuestion"]>;
/** A closed reminder remembers the message number. A late answer from another window can't bring it back. */
export type InputHint = Question | { seq: number; closed: true };

export const QUESTION_CHARS = 240;
export const ASK_INSTRUCTION =
  "\n\nOne exception, even after NEEDS or DONE: if the AGENT still wants the PERSON to answer, append a final line INPUT: followed by the exact question sentence copied from ANSWER (including punctuation). " +
  "Include yes/no decisions like Shall I continue? Exclude quotes, examples, rhetorical or self-answered questions and optional offers like let me know if anything is wrong. Otherwise omit this line.";
export const SETTLE_INSTRUCTION =
  "\n\nOnly if ANSWER explicitly resolves or withdraws PENDING, append SETTLED on its own final line. Unrelated progress or silence leaves it open.";

// Preserve indices, including for a question containing a quoted name or a code span. Only a sign outside counts.
const blank = (s: string) => " ".repeat(s.length);
const inline = /`+[^`\n]*`+|"[^"\n]*"|“[^”\n]*”|«[^»\n]*»|‘[^’\n]*’|(?<!\p{L})'[^'\n]*'(?!\p{L})|https?:\/\/\S+|\]\([^)\n]*\)/gu;
const sign = /[?？؟¿]|(?:^|[.!。])\s*(?:please (?:choose|confirm|specify|pick|tell me|send me)|(?:can|could|would|will) you|shall I|which (?:one|of)|do you (?:want|prefer))\b/im;

export function prose(text: string): string {
  let fence = "";
  return text.split("\n").map((line) => {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence !== "") {
      if (mark?.startsWith(fence) && line.trim() === mark) fence = "";
      return blank(line);
    }
    if (mark) fence = mark;
    if (mark || /^(?:\s*>| {4}|\t)/.test(line)) return blank(line);
    return line.replace(inline, blank);
  }).join("\n");
}

export const signAt = (plain: string): number => plain.search(sign);

/** Never let a model's annotation become a suggested message. Only a single, verbatim, in-prose sentence counts. */
export function readJudgement(written: string, answer: string, plain: string, seq: number, pending: boolean): { messages: string; hint?: InputHint } {
  const lines = written.trimEnd().split(/\r?\n/);
  const marker = lines.findIndex((l) => /^\s*(?:INPUT\s*:|SETTLED\s*$)/i.test(l));
  if (marker < 0) return { messages: written };
  const messages = lines.slice(0, marker).join("\n");
  if (marker !== lines.length - 1 || !/^(?:CHOICE|NEEDS|DONE|OPEN|LOST)$/i.test(lines[0]!.trim())) return { messages };
  const last = lines[marker]!.trim();
  if (last === "SETTLED" && pending) return { messages, hint: { seq, closed: true } };
  const sentence = /^INPUT:\s*(.+)$/.exec(last)?.[1]?.trim();
  if (!sentence || sentence.length > QUESTION_CHARS || !/\p{L}/u.test(sentence)) return { messages };
  for (let start = answer.indexOf(sentence); start >= 0; start = answer.indexOf(sentence, start + 1)) {
    const end = start + sentence.length;
    if (signAt(plain.slice(start, end)) >= 0 && !/\p{L}/u.test(answer[start - 1] ?? "") && !/\p{L}/u.test(answer[end] ?? "")) {
      return { messages, hint: { seq, start, end } };
    }
  }
  return { messages };
}
