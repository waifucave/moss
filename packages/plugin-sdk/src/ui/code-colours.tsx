// Colours for code a coding session shows (a finished block, a changed line), from its pieces (`code-pieces.ts`).
// The words are never changed: joining the pieces gives the code back, so copying and searching read the same text.
import { createContext, type ReactNode } from "react";
import { pieces } from "./code-pieces";

export { MAX_COLOURED, pieces, type Piece } from "./code-pieces";

/** Whether code blocks wear colours: on in MOSS Code's transcript, off wherever else Markdown is drawn. */
export const CodeColours = createContext(false);

export function coloured(code: string, language: string | undefined): ReactNode | undefined {
  const cut = pieces(code, language);
  return cut?.map((p, i) => (p.is === undefined ? p.text : <span key={i} data-code={p.is}>{p.text}</span>));
}
