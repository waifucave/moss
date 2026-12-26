import { windowWords } from "@waifucave/moss-plugin-sdk/ui/bridge";
import en from "../window/locales/en.json" with { type: "json" };

export const windowText = windowWords(en.strings);

// Session states also drive ordering and styling. Those comparisons use
// stable values even if the person switches language during a turn.
export const sessionStates = en.strings;
const states = ["running", "waiting", "ended", "done", "stopped", "failed", "needsYou"] as const;
export function sessionStateText(state: string): string {
  const match = states.find(k => en.strings[`moss.bots.session.${k}`] === state);
  return match ? windowText(`moss.bots.session.${match}`) : state;
}
