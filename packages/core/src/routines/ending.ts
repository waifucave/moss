// Whether a routine's run has something for the conversation (2026-12-26). Its last message says so itself, with the word it begins or ends with. One that says
// neither is asked once, in the run, before anything reaches the conversation: a model that was told to stay silent ends with a sentence all the same ("The page looks
// fine."), and as a report that would be read by the whole conversation to say nothing. Nothing is guessed from what the words mean: an answer that isn't a clear
// "nothing" is a report.

/** Said to every run that comes back beside the conversation, for a routine whose instructions were written before the tool said it (`ROUTINE_LOOKS`). */
export const LOOK_WORDS = "[To look at an app, attach to it: that works behind other windows. Take the whole screen, or bring the app to the front, only for what the attached app doesn't take.]";

/** What each run that may have nothing to say is told, at its end. */
export const ENDING_WORDS = "[You can't message the person from here, also where what you do says to: your report goes to your conversation, and you tell them there. Your last message decides whether anything reaches it. When there is something the person or you need to know there, begin it with REPORT: and say it. When all is as it should be, nothing is new, or what you do says to stay silent then, make it the single word NOTHING: a line like \"all looks well\" is no report.]";
export const ENDING_QUESTION = "[Does your conversation need to hear what you just wrote? If all is as it should be, nothing is new, or what you do says to stay silent then, answer with the single word NOTHING, and nobody is told. Otherwise answer with the single word REPORT, and it goes there as you wrote it.]";

/** The most the model MOSS runs itself has for that question: a small model that writes on, or one that doesn't answer, would hold the run and every other
 *  chat that waits for it. After either the run's own words are its report. (One word is asked for; on a slow computer it takes a few seconds.) */
export const SMALL_ENDING = { ms: 60_000, characters: 600 };

/** What the run wanted to send the person and couldn't: nothing goes out from a run, and the tool says so. Its words, the latest last; "" where it didn't try. */
export function wantedToSay(records: readonly { type: string; event?: unknown }[]): string {
  return records.flatMap((r) => {
    const e = r.type === "driver" ? r.event as { type?: unknown; name?: unknown; argsJson?: unknown } : undefined;
    if (e?.type !== "tool_call" || typeof e.name !== "string" || !/(?:^|__)MessagePerson$/.test(e.name) || typeof e.argsJson !== "string") return [];
    let text: unknown;
    // (`text`: as the field was called until 2026-12-27.)
    try { const said = JSON.parse(e.argsJson) as { body?: unknown; text?: unknown } | null; text = said?.body ?? said?.text; } catch { return []; }
    return typeof text === "string" && text.trim() !== "" ? [text.trim()] : [];
  }).join("\n\n");
}

export const isNothing = (text: string): boolean => /^[\s"'`*_.]*nothing[\s"'`*_.!]*$/i.test(text);

/** What a run's last message says: there is nothing, a report, or (undefined) neither word. */
export function endingOf(text: string | undefined): { nothing: true } | { report: string } | undefined {
  const said = (text ?? "").trim();
  if (said === "" || isNothing(said)) return { nothing: true };
  const report = /^[*_#`\s]*REPORT(?![A-Za-z])[*_`]*\s*[:.\-\u2013\u2014]?[*_`]*\s*/.exec(said);
  if (report !== null) return { report: said.slice(report[0].length).trim() };
  return isNothing(said.slice(said.lastIndexOf("\n") + 1)) ? { nothing: true } : undefined;
}
