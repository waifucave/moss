// What an agent is told beside a message the person said aloud (`UserInput.spoken`): facts in the engine's own words, before the message, as the device line is.
// What was heard of its answer is quoted, never spoken to it.
import type { SpokenWords } from "@waifucave/moss-protocol";

const SAID = "Said aloud in a live conversation and written down by a machine: a word may be misheard. The answer is spoken as it is written.";
const THROUGH = "Said aloud in a live conversation and written down by a machine: a word may be misheard. A voice model talks with the person and hands work over; it retells the answer in its own words.";
const HEARD_MAX = 300, UNHEARD_MAX = 1_500;
/** One line in quotes that nothing in it can end. */
const quoted = (text: string): string => JSON.stringify(text.replace(/\s+/g, " ").trim());
const newest = (text: string, most: number): string => (text.length <= most ? text : `…${text.slice(-most)}`).toWellFormed();
const first = (text: string, most: number): string => (text.length <= most ? text : `${text.slice(0, most)}…`).toWellFormed();

export function spokenLine(spoken: SpokenWords | undefined): string | undefined {
  if (spoken === undefined) return undefined;
  const { through } = spoken;
  const said = through === undefined ? SAID : [THROUGH, ...(through.said !== undefined && through.said.trim() !== "" ? [`It said before: ${quoted(newest(through.said, HEARD_MAX))}.`] : []), `It asks: ${quoted(first(through.asks, UNHEARD_MAX))}.`].join(" ");
  if (spoken.cut === undefined) return `[${said}]`;
  const { heard, unheard } = spoken.cut;
  const cut = heard === undefined ? "How much of it was heard isn't known."
    : [heard.trim() === "" ? "None of it was heard." : `Heard: ${quoted(newest(heard, HEARD_MAX))}.`, ...(unheard !== undefined && unheard.trim() !== "" ? [`Not heard: ${quoted(first(unheard, UNHEARD_MAX))}.`] : [])].join(" ");
  return `[${said} The person talked over the answer before. ${cut}]`;
}
