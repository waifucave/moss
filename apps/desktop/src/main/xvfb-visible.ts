// CI only: the acceptance host's surfaces as REAL, fully visible windows on a virtual display. Nobody looks at an xvfb display, and a window
// shown there takes the same path a person's host takes (placed, composited, pressed); the offscreen path the headless host otherwise takes
// stopped producing frames on a Linux runner (acceptance step 125). The owner's rule is that no test run draws a window on his screen, so
// this turns on ONLY when ALL of these hold, and says one line when the variable is set and something else is missing:
//   - a test-marked or acceptance build: index.ts guards the CALL with the compile-time expression itself, so a release build folds it and carries
//     none of this module (the string below is in `TEST_ONLY_APP_STRINGS`, which the packaged-app marker check reads),
//   - Linux, `CI=true`, and the workflow's own `MOSS_TEST_VISIBLE_ON_XVFB=1` (set in no script a person runs),
//   - the display really is a virtual one: the process listening on the display's X socket is `Xvfb` (asked of the OS, `ss -xlp`).
// Pure, so Bun tests it (test/xvfb-visible.test.ts); the one probe is index.ts's.

export type VisibleDecision = { on: boolean; line: string | undefined };

/** The name of the process listening on `/tmp/.X11-unix/X<n>` (the socket of `display`, ":99" or ":99.0"), from `ss -xlp`'s output; undefined when none is named. */
export function xServerOf(ssOutput: string, display: string): string | undefined {
  const m = /^:(\d+)/.exec(display);
  if (m === null) return undefined;
  const socket = `/tmp/.X11-unix/X${m[1]}`;
  for (const row of ssOutput.split("\n")) {
    const at = row.indexOf(`${socket} `);
    if (at < 0) continue;
    const who = /users:\(\("([^"]+)"/.exec(row);
    if (who !== null) return who[1];
  }
  return undefined;
}

export function visibleOnXvfb(input: { platform: NodeJS.Platform; env: Readonly<Record<string, string | undefined>>; server: () => string | undefined }): VisibleDecision {
  if (input.env.MOSS_TEST_VISIBLE_ON_XVFB !== "1") return { on: false, line: undefined };
  const stay = (why: string): VisibleDecision => ({ on: false, line: `window: visible-on-xvfb asked for but not taken (${why}); the host's surfaces stay offscreen` });
  if (input.platform !== "linux") return stay("not Linux");
  if (input.env.CI !== "true") return stay("CI is not true");
  const display = input.env.DISPLAY ?? "";
  if (display === "") return stay("no DISPLAY");
  const server = input.server();
  if (server !== "Xvfb") return stay(`the server on ${display} is ${server === undefined ? "not known" : server}, not Xvfb`);
  return { on: true, line: `window: visible-on-xvfb: ${display} is served by Xvfb; the host's surfaces are real visible windows` };
}

/** The surfaces this mode makes visible: the island and the pill (by their ids in the plugin's entry), and no other. Any other window of the host
 *  that is shown still fails the "shown while headless" check. */
export function visibleSurface(on: boolean, surfaceId: string | undefined): boolean {
  return on && (surfaceId === "island" || surfaceId === "pill");
}
