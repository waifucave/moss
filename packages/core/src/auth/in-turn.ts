// Windows' credential store loses changes made side by side: a removal it calls done can still be there, and a value just written can be gone
// (counted on Windows Server 2025, 2026-12-24: 750 of 750 removals held one at a time, 658 of 750 beside another). So this process makes its
// calls one after another, and a change counts only once a read shows it; one that doesn't hold is made again, and said when it never does.
// Another process that writes to it at that moment is not in this line: then an item can be there again after a read said it was gone (two
// processes, Windows Server 2025, 2026-12-25: 1 of 600; one process: none of 600). A release keeps only its secrets file's key there; that
// file gave none back in 1,266 removals, 666 of them beside a second process that wrote to it.
// A Mac's Keychain needs none of this: through `keychain-worker.ts`, on a throwaway keychain file, none of 6,000 came back at once, 50 ms later or
// at the end (macOS 15.8 and 26.7, 2026-12-25: 2,000 alone, 2,000 beside a process that wrote now and then, 2,000 beside one that never stopped).
import { ContractError } from "../contracts/common";
import type { SecretsCalls } from "./test-isolation";

/** How often a change is made before it is said not to hold. */
export const CHANGE_TRIES = 5;
/** A call that gives no answer for this long holds the others up no longer. */
export const TURN_MS = 10_000;

/** `real`'s calls one at a time, each change confirmed by a read. `real` is asked for at each call. */
export function inTurn(real: () => SecretsCalls, waitMs = 40, turnMs = TURN_MS): SecretsCalls {
  let last: Promise<unknown> = Promise.resolve();
  const next = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = last.then(fn);
    let timer: ReturnType<typeof setTimeout> | undefined;
    last = Promise.race([run.catch(() => undefined), last.then(() => new Promise((r) => { timer = setTimeout(r, turnMs); timer.unref?.(); }))]).finally(() => clearTimeout(timer));
    return run;
  };
  type Item = { service: string; name: string };
  /** Makes the change until a read answers `want`. */
  const hold = async (o: Item, want: string | null, change: () => Promise<unknown>): Promise<void> => {
    for (let i = 1; ; i++) {
      await change();
      if (((await real().get({ service: o.service, name: o.name })) || null) === want) return;
      if (i >= CHANGE_TRIES) throw new ContractError("busy", want === null ? "the credential store still holds an item after it was removed" : "the credential store didn't keep an item that was written");
      await new Promise((r) => setTimeout(r, waitMs * i));
    }
  };
  return {
    get: ((o: Item) => next(() => real().get(o))) as SecretsCalls["get"],
    set: ((o: Item & { value: string }) => next(() => hold(o, o.value || null, () => real().set(o)))) as SecretsCalls["set"],
    delete: ((o: Item) => next(async () => {
      let had = false;
      await hold(o, null, async () => { had = (await real().delete(o)) || had; });
      return had;
    })) as SecretsCalls["delete"],
  };
}
