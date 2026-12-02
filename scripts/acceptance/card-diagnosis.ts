// What a failing "the island drew an empty card" step prints, so the job log alone says whether the card page was late (the harness: the
// page draws, the picture was taken before) or the card really had nothing to show (the product). The evidence used to be only in artifacts.
// Nothing here is read for a verdict: it only builds the failure line's second half.
import { cpus, freemem, loadavg, totalmem } from "node:os";

/** The app's own lines about cards, from the log a step reads (the app's own output, which names the card, then the kept app.log, which does not:
 *  its classed lines drop the id): the lines that name this card, and the card timing lines (the arrival, the first ask, the frames and buttons
 *  first shown, the redraw, the fallback). The log has no clock; a line's own "N ms after it arrived" is its timing. Each cut at 150 characters,
 *  the newest `max` kept. */
const TIMING = /^(?:card: (?:a [a-z-]{1,24} card .* arrived|first ask in |frames asked in |a button visible in |both buttons visible in |pending told to |fallback timer armed|the (?:window's strip|fallback card))|sealed: .* (?:said nothing visible|(?:not )?visible in ))/;
export function cardLogLines(log: string, cardId: string, max = 14): string[] {
  const own = log.split("\n").filter((l) => /^(?:card|sealed|island|surface):/.test(l) && (l.includes(cardId) || TIMING.test(l)));
  return own.slice(-max).map((l) => l.replace(cardId, "<card>").slice(0, 150));
}

/** The runner's load at this moment, in one phrase: the load average over 1 minute against its cores, and the memory still free. */
export function loadNote(): string {
  const [one] = loadavg();
  return `load ${one?.toFixed(1) ?? "?"} on ${cpus().length} cores, ${Math.round(freemem() / 1048576)} of ${Math.round(totalmem() / 1048576)} MB memory free`;
}

/** A sealed document's address as `element (text length)`: the part after the card's id, never the token. */
export function sealedFrameLine(url: string, cardId: string, textLength: number): string {
  let tail = "?";
  try {
    const u = new URL(url);
    const at = decodeURIComponent(u.pathname).split(`/${cardId}/`)[1];
    tail = (at ?? u.pathname).slice(0, 40);
  } catch { /* an address that does not parse */ }
  return `${tail} (${textLength} chars)`;
}

/** The later pictures of the island, taken seconds after the failing one: `[after ms, colours]` pairs as a phrase. A card that is whole later
 *  was drawn late (the harness looked too early); one that stays one colour is empty. */
export function laterPictures(shots: readonly { afterMs: number; colours: number }[]): string {
  return shots.length === 0 ? "no later picture" : shots.map((s) => `${(s.afterMs / 1000).toFixed(0)} s later ${s.colours} colour(s)`).join(", ");
}
