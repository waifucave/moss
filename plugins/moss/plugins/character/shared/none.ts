/** A bot's `botFigure` that means it has no character. (A choice's value is never empty.) */
export const NO_FIGURE = "none";
/** The character a bot was given, or "". */
export const given = (figure: string | undefined): string => (figure === undefined || figure === NO_FIGURE ? "" : figure);
/** What a bot's portrait was drawn of: the way portraits are framed (raise it when that changes), the character, and what its pack says of it. */
const FRAMED = "1";
export const portraitOf = (figure: string, rest: string): string => `${FRAMED} ${figure} ${rest}`;
