// What a bot on this computer is offered of computer use, and what a call to it answers. The tool list is read from the requests the
// scripted model received (the list the model was given), not from settings. Where no helper can start (Windows, Linux) the bot is
// offered no computer-use tool, and a call to one, were it offered, answers at once in plain words. On macOS the helper exists, so the
// rows only say what the bot was offered and what a call answered. Kept apart from run.ts (which starts a run when loaded) so the
// verdict can be unit-tested.

export const COMPUTER_USE_OFFERED_STEP = "a bot on this computer is offered no computer-use tool it cannot start (the tool list the model receives names none on Windows and Linux)";
export const COMPUTER_USE_CALL_STEP = "calling a computer-use tool on this computer answers at once, in plain words (a row that finds none offered says so)";

/** The tools a model is given for computer use: the ComputerV2 and legacy Computer tools by any of their names, and a plugin's own. */
const COMPUTER_USE_TOOL = /(^|__)(computer_v2(__script)?|computer__computer|computer|computerv2|computeruse|computer_use|opensky[a-z_]*)$/i;

/** The computer-use tools among the tool names the requests offered (callable) or declared. */
export function computerUseTools(names: readonly string[]): string[] {
  return [...new Set(names.filter((n) => COMPUTER_USE_TOOL.test(n)))].sort();
}

/** Where the computer-use helper cannot start: Windows and Linux. */
export const helperCannotStart = (platform: string): boolean => platform === "win32" || platform === "linux";

/** Why the bot's tool list is wrong for this computer, or undefined when it is right. */
export function offeredWrong(o: { platform: string; offered: readonly string[] }): string | undefined {
  if (helperCannotStart(o.platform) && o.offered.length > 0) return `the model was offered ${o.offered.join(", ")} on ${o.platform}, where nothing starts it`;
  return undefined;
}

/** Why the call's answer is wrong, or undefined when it is right: an answer, plain, within the wait. */
export function callWrong(o: { platform: string; offered: readonly string[]; call?: { text: string; isError: boolean; ms: number; hung?: boolean } }): string | undefined {
  if (o.offered.length === 0 || o.call === undefined) return undefined;
  const c = o.call;
  if (c.hung === true) return `${o.offered[0]} did not answer within ${Math.round(c.ms / 1000)} s`;
  if (!helperCannotStart(o.platform)) return undefined;
  if (c.text.trim() === "") return `${o.offered[0]} answered with no words (error: ${c.isError})`;
  if (c.ms > 15_000) return `${o.offered[0]} took ${Math.round(c.ms / 1000)} s to answer`;
  return undefined;
}
