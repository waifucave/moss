// Electron crashes when the app ends while a window's page is being loaded (a memory fault: 0xC0000005 on Windows, SIGBUS on the Mac). It happens to a person who quits
// just as the engine came back after a crash, when every window loads its page anew, unseen (`UiRuntime.engineBack`). By then everything is saved and the engine told, so
// the app waits, its windows hidden, until no page has been loading for a moment, and never long. Every other quit ends at once.

/** So long after the engine came back a quit still looks whether a page loads. */
const ENGINE_BACK_MS = 10_000;
/** Whether the app's end waits at all: `engineBackAt`, when the windows were last drawn anew for an engine that came back (0: never). */
export const mayLoad = (engineBackAt: number, now: number): boolean => engineBackAt > 0 && now - engineBackAt <= ENGINE_BACK_MS;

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
