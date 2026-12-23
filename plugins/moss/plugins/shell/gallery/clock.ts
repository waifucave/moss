// The gallery's clock: imported first, so what a fixture reckons from the time as it loads is reckoned from this one too.
/** Thursday, November 5, 2026, 16:30 UTC: every fixture's clock. */
export const NOW = Date.UTC(2026, 10, 5, 16, 30);

export const pinClock = (): void => {
  Date.now = () => NOW;
};
