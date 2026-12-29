/** A bot's `botFigure` that means it has no character. (A choice's value is never empty.) */
export const NO_FIGURE = "none";
/** The character a bot was given, or "". */
export const given = (figure: string | undefined): string => (figure === undefined || figure === NO_FIGURE ? "" : figure);
