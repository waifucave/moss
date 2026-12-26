// A computer use call that runs when the person pauses the bots ends there (the coordinator's decision of 2026-12-26: who pauses while a bot clicks
// through a loop means now). Every other call goes on, and the session holds at its next one, as `bots/gate.ts` says. The bot hears of it once it may
// act again: until then the call waits, so its turn goes no further.
import { ContractError } from "../../contracts/common";

/** Whether the pause lets the session act now, and word of every change of that. */
export interface ActGate { mayAct(): boolean; watch(fn: () => void): () => void }

/** The two plugins that work the person's screen (OpenSky, on a Mac and on Linux and Windows). */
export const actsOnScreen = (server: { plugin: string }): boolean => server.plugin === "moss/opensky" || server.plugin === "moss/opensky-browser";

/** What holds whatever the pause's length: the call was under way, so its first steps may have landed. Whether its code had started, and so whether its runtime
 *  started over, isn't known here. */
const ENDED = "The user paused the bots while this call was under way, so it was ended where it stood. Part of it may be done, such as its first clicks. Names kept from earlier calls may be gone; if so, attach again.";
/** What the bot reads in place of the call's result, once the bots are let go again. */
export const PAUSED_MID_ACT = `${ENDED} The bots are let go again now. Look first at what is done, then go on from there; don't just run the call again.`;
/** The same where the bot may not act yet: the pause outlasted how long a call can wait, or this environment no longer runs the bot. */
export const PAUSED_STILL = `${ENDED} You may not act yet: the bots are still paused, or another environment runs you now. Once you may, look first at what is done; don't just run the call again.`;

/** Runs the call; once the session may no longer act it is cancelled, and `lifted` is waited for: whether the session may act again (false: the bots stayed
 *  paused too long, or it was stopped meanwhile). */
export async function endedByPause<T>(gate: ActGate, signal: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<T>, lifted: () => Promise<boolean>): Promise<{ result: T } | { paused: string }> {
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
  return { paused: await lifted().catch(() => false) ? PAUSED_MID_ACT : PAUSED_STILL };
}
