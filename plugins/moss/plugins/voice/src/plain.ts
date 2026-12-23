// What the person said, as the one plain line that is sent for him.

/** The most a transcription sends as the user's message; longer is cut. */
export const TALK_TEXT_MAX = 2_000;

/** A transcription as the message it sends: control, line-break, zero-width and direction characters to one space (the
 *  SDK's `plainLine`), runs of space to one, trimmed, and cut to `max` (never half a surrogate pair). */
export function spokenText(raw: string, max: number = TALK_TEXT_MAX): string {
  const line = raw.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, " ").replace(/\s+/g, " ").trim();
  if (line.length <= max) return line;
  let cut = line.slice(0, max);
  if (/[\ud800-\udbff]$/.test(cut)) cut = cut.slice(0, -1);
  return cut.trimEnd();
}
