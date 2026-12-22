// The "visual answers" section of a bot's instructions: the catalogue of what a reply may draw (OpenUI Lang: buttons,
// charts, forms), behind the bot's switch (`BotRecord.visualAnswers`, read as on when absent).
//
// The engine never imports plugin client code: the text is `visualAnswersPrompt()` of the conversation plugin's
// catalogue, committed beside this file as `visual-answers.md` and embedded at bundle time (as the built-in skills are),
// and `tests/visual-answers.test.ts` fails when the file differs from what the catalogue makes now (it writes the file
// itself when run with `MOSS_WRITE_VISUAL_ANSWERS=1`).
//
// Where it goes: at the END of the bot's own `<bot-instructions>` text, which the harness puts before the memory block.
// It is the same text on every build, so the system prompt's cached prefix holds through it; only an edit of the switch
// or of the instructions reopens the runtime on a new prompt (the driver reopens on a changed `instructions` string).
/// <reference path="../ambient-md.ts" />
import text from "./visual-answers.md" with { type: "text" };

/** The committed catalogue text (about 2.9k tokens). */
export const VISUAL_ANSWERS_TEXT: string = text.trim();

/** A record's switch: on unless it is explicitly `false`. */
export function visualAnswersOn(record: { visualAnswers?: boolean } | undefined): boolean {
  return record?.visualAnswers !== false;
}

/** The bot's instructions with the catalogue section after them (the instructions alone when the switch is off). */
export function withVisualAnswers(instructions: string, on: boolean): string {
  if (!on) return instructions;
  const own = instructions.trim();
  return own === "" ? VISUAL_ANSWERS_TEXT : `${own}\n\n${VISUAL_ANSWERS_TEXT}`;
}
