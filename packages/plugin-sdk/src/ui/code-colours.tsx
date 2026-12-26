// Colours for code a coding session shows (a finished block, a changed line), from its pieces (`code-pieces.ts`).
// The words are never changed: joining the pieces gives the code back, so copying and searching read the same text.
import { createContext, type ReactNode } from "react";
import { byLine, type CodePiece, pieces } from "./code-pieces";

export { byLine, MAX_COLOURED, pieces, type CodePiece, type Piece } from "./code-pieces";

/** Whether code blocks wear colours: on in MOSS Code's transcript, off wherever else Markdown is drawn. */
export const CodeColours = createContext(false);

const drawn = (cut: readonly CodePiece[]): ReactNode => cut.map((p, i) => (p.is === undefined && p.strong === undefined ? p.text : <span key={i} data-code={p.is} data-strong={p.strong === true ? "" : undefined}>{p.text}</span>));

export function coloured(code: string, language: string | undefined): ReactNode | undefined {
  const cut = pieces(code, language);
  return cut && drawn(cut);
}

/** The same for what draws a line at a time: read as a whole, so a string over several lines keeps its colour. */
export function colouredLines(code: string, language: string | undefined): ReactNode[] {
  const cut = pieces(code, language);
  return cut === undefined ? code.split("\n") : byLine(cut).map(drawn);
}
