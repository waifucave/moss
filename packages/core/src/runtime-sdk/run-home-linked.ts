// Whether this build applies run homes (`run-home-support.ts` has what hangs on it), alone: `agent/paths.ts` asks it, and with that nearly every thread of the
// engine does. Asked of the runtime host itself, it brought the whole host and the model catalog into each of them (16 MB to read before the first answer).
// The host is MOSS's own source and has the builder: `run-home-support.test.ts` holds the two together.
const linked = true;
let testOverride: boolean | undefined;

/** Whether the runtime host this daemon was built with applies run homes. */
export function linkedRouterSupportsRunHome(): boolean {
  return testOverride ?? linked;
}

/** TEST ONLY: pin `linkedRouterSupportsRunHome()` (`undefined` restores the linked answer). A test
 *  that sets it must restore it in a `finally`/`afterEach`. */
export function setRunHomeSupportForTests(value: boolean | undefined): void {
  testOverride = value;
}
