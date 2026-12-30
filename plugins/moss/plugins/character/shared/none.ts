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

/** What a bot's character can do, as it is kept for the bot (`botFigureHas`): whose it is, and the names its model answers to. */
export interface Abilities { of: string; expressions: string[]; motions: string[]; parts: string[] }
const MOST = 48;
export function abilities(figure: string, names: { expressions: readonly string[]; motions: readonly string[]; outfits: readonly { name: string }[] }): string {
  const v: Abilities = { of: figure, expressions: names.expressions.slice(0, MOST), motions: names.motions.slice(0, MOST), parts: names.outfits.slice(0, 16).map((o) => o.name) };
  // (A setting holds so much; names at their very longest are cut to what fits.)
  while (JSON.stringify(v).length > 8_000) (v.motions.length > 0 ? v.motions : v.expressions).pop();
  return JSON.stringify(v);
}
/** What is kept, when it is of the character the bot has now. */
export function abilitiesOf(kept: unknown, figure: string): Abilities | undefined {
  try {
    const v = JSON.parse(typeof kept === "string" ? kept : "") as Partial<Abilities> | null;
    const list = (x: unknown): string[] => (Array.isArray(x) ? x.filter((n): n is string => typeof n === "string") : []);
    return v !== null && typeof v === "object" && v.of === figure ? { of: figure, expressions: list(v.expressions), motions: list(v.motions), parts: list(v.parts) } : undefined;
  } catch { return undefined; }
}
