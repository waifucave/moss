/** A bot's `botFigure` that means it has no character. (A choice's value is never empty.) */
export const NO_FIGURE = "none";
/** The character a bot was given, or "". */
export const given = (figure: string | undefined): string => (figure === undefined || figure === NO_FIGURE ? "" : figure);
/** A bot's kept portrait: whose it is, then the picture (the setting `botPortrait`). */
export const portraitOf = (figure: string, picture: string): string => `${figure}\n${picture}`;
/** Whose the kept portrait is, or "". */
export const keptPortrait = (kept: string | undefined): string => (kept === undefined || !kept.includes("\n") ? "" : kept.slice(0, kept.indexOf("\n")));
/** What a portrait stands for on this environment: the way portraits are framed (raise it when that changes), the character, and its files now. */
const FRAMED = "1";
export const seenPortrait = (figure: string, files: string): string => `${FRAMED} ${figure}\n${files}`;
/** Why a character can't be shown, kept with whose it is (`botFigureFailed`); "" for none, or for another one. */
export const failureOf = (figure: string, why: string): string => (why === "" ? "" : `${figure}\n${why}`);
export const failedNow = (kept: string | undefined, figure: string): string => (kept?.startsWith(`${figure}\n`) === true ? kept.slice(figure.length + 1) : "");
