// The row of answers every question in MOSS Code ends with (its look: answers.css, in the app's layer sheet): quiet buttons and one that stands out,
// with the key that presses it, and an arrow with the other ways where it has some. The app's sealed buttons wear the same measures (sealed-look.ts
// `compact`, `split`, `caps`), so a card's row and a page's are one row.
export { Answer, Answers, AnswerCaps, AnswerChoice, AnswerSplit, ReturnMark, type AnswerProps, type AnswerSplitProps } from "./Answers";
export { FRESH_MS, isAnswerKey, useAnswerKey } from "./key";
