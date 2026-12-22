// A helper for the screen rows whose `ready` says whether it is its own responsible process (what a helper that answers `permissions` does), on
// the in-memory wire: it answers `permissions` and `ask` from the state a test holds, and changes it as the person would.
import type { SpawnHelper } from "../../src/screen/helper";
import { FakeHelper, type Op } from "./fakes";

/** A helper that says in its `ready` whether it is its own responsible process (what a helper that answers `permissions` does), and answers
 *  `permissions` and `ask` from `state`: an `ask` gives `afterAsk` (the person said yes at macOS's prompt). */
export function grantingHelper(state: { grants: { screenRecording: boolean; accessibility: boolean; restart?: boolean; refused?: string; id?: string }; afterAsk?: { screenRecording: boolean; accessibility: boolean }; responsible?: boolean; reportsGrants?: boolean }) {
  const helper = new FakeHelper();
  const asks: number[] = [];
  const spawn: SpawnHelper = (io) => {
    helper.silent = true;
    const proc = helper.spawn(io);
    queueMicrotask(() => helper.event({ ev: "ready", version: 1, pid: 4242, ...(state.reportsGrants === false ? {} : { responsible: state.responsible ?? true }) }));
    return {
      kill: () => proc.kill(),
      write(bytes) {
        proc.write(bytes);
        const last = helper.received[helper.received.length - 1] as Op;
        if (state.reportsGrants === false) return;
        if (last.op === "ask") {
          asks.push(1);
          if (state.afterAsk !== undefined) state.grants = state.afterAsk;
        }
        if (last.op === "permissions" || last.op === "ask") queueMicrotask(() => helper.event({ ev: "permissions", ...state.grants }));
      },
    };
  };
  return { helper, spawn, asks };
}
