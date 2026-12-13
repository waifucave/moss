// What a coding session is offered of computer use. The tool list is read from the requests the scripted model received: the tools it
// can call and the ones declared to it deferred (a deferred tool is still offered: the model loads it when it wants it). Where no worker
// can start (Windows, Linux) no computer-use tool is offered; on a Mac the ComputerV2 tool is. What a call answers on Windows and Linux is
// the parity rows' (packages/core/test/parity). Kept apart from run.ts (which starts a run when loaded) so the verdict can be unit-tested.

export const COMPUTER_USE_OFFERED_STEP = "a coding session on this computer is offered the ComputerV2 tool only where its worker can start: on a Mac it is among the tools the model is given (declared deferred counts), on Windows and Linux none is";

/** The tools a model is given for computer use: ComputerV2 and the legacy Computer tool, by any of their names. */
const COMPUTER_USE_TOOL = /(^|__)(computer_v2(__script)?|computer__computer|computerv2|computer)$/i;

/** The computer-use tools among the tool names the requests offered (callable) or declared (deferred included). */
export function computerUseTools(names: readonly string[]): string[] {
  return [...new Set(names.filter((n) => COMPUTER_USE_TOOL.test(n)))].sort();
}

/** Where the computer-use worker cannot start: Windows and Linux. */
export const helperCannotStart = (platform: string): boolean => platform === "win32" || platform === "linux";

/** Why the session's tool list is wrong for this computer, or undefined when it is right. */
export function offeredWrong(o: { platform: string; offered: readonly string[] }): string | undefined {
  if (helperCannotStart(o.platform) && o.offered.length > 0) return `the model was offered ${o.offered.join(", ")} on ${o.platform}, where nothing starts it`;
  if (o.platform === "darwin" && !o.offered.some((n) => /computer_v2|computerv2/i.test(n))) return "the model was offered no ComputerV2 on a Mac";
  return undefined;
}
