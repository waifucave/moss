// Windows: Electron crashes (exit code 0xC0000005) when the app ends while a window's page is being loaded, 24 times in 100 on GitHub's machines (0 in 60 with this wait). It happens to a person who
// quits just as the engine came back after a crash, when every window loads its page anew, unseen (`UiRuntime.engineBack`). By then everything is saved and the engine
// told, so the app waits, its windows hidden, until no page has been loading for a moment, and never long.

/** No page loads for so long: a loading that was asked for a moment ago has begun by then. */
export const QUIET_MS = 400;
/** A page that never comes to its end doesn't keep the app. */
export const LONGEST_MS = 3_000;
const LOOK_MS = 25;

export function onceQuiet(o: { loading(): boolean; now(): number; later(fn: () => void, ms: number): void; quietMs?: number }, done: () => void): void {
  const began = o.now();
  let since = began;
  const look = () => {
    const now = o.now();
    if (o.loading()) since = now;
    if (now - since >= (o.quietMs ?? QUIET_MS) || now - began >= LONGEST_MS) done();
    else o.later(look, LOOK_MS);
  };
  look();
}
