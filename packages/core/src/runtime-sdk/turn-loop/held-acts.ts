// A computer use call that runs when the person pauses the bots ends there (the coordinator's decision of 2026-12-26: who pauses while a bot clicks
// through a loop means now). Every other call goes on, and the session holds at its next one, as `bots/gate.ts` says. The bot hears of it once it may
// act again: until then the call waits, so its turn goes no further.
import { ContractError } from "../../contracts/common";

/** Whether the pause lets the session act now, and word of every change of that. */
export interface ActGate { mayAct(): boolean; watch(fn: () => void): () => void }

/** The two plugins that work the person's screen (OpenSky, on a Mac and on Linux and Windows). */
export const actsOnScreen = (server: { plugin: string }): boolean => server.plugin === "moss/opensky" || server.plugin === "moss/opensky-browser";

/** What the bot reads in place of the call's result, once the bots are let go again. */
export const PAUSED_MID_ACT = "The user paused the bots while this call ran, so it was ended where it stood: some of it may be done, the rest is not. The bots are let go again now. The runtime started over and kept names are gone: attach again and look before you go on.";

/** Runs the call; once the session may no longer act it is cancelled, and `lifted` is waited for: its words, where it has any (the call's own stop, or the
 *  bots stayed paused too long), else `PAUSED_MID_ACT`. */
export async function endedByPause<T>(gate: ActGate, signal: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<T>, lifted: () => Promise<string | undefined>): Promise<{ result: T } | { paused: string }> {
  const pause = new AbortController();
  const look = () => { if (!gate.mayAct()) pause.abort(new ContractError("cancelled", "the bots were paused")); };
  const off = gate.watch(look);
  try {
    look();
    return { result: await run(signal === undefined ? pause.signal : AbortSignal.any([signal, pause.signal])) };
  } catch (err) {
    // The call's own failure, or its own stop, is told as it is.
    if (!pause.signal.aborted || signal?.aborted === true) throw err;
  } finally {
    off();
  }
  return { paused: await lifted() ?? PAUSED_MID_ACT };
}
