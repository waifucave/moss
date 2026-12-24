// CI only: the windows an acceptance run drives (the host's surfaces, MOSS Code's and MOSS's own) as REAL, fully visible windows on a virtual display. Nobody looks at an xvfb display, and a window
// shown there takes the same path a person's window takes (placed, composited, pressed). A headless run's other ways don't draw as one does: the offscreen path
// stopped producing frames on a Linux runner (acceptance steps 125 and 115), and a never-shown window draws about once a second and leaves every second picture
// unanswered (measured on 2026-12-23; the unit canvas-app lost its window that way in three runs of one day). The owner's rule is that no test run draws a window on his screen, so
// this turns on ONLY when ALL of these hold, and says one line when the variable is set and something else is missing:
//   - a test-marked or acceptance build: each app's index.ts guards the CALL with the compile-time expression itself, so a release build folds it and carries
//     none of this module (the string below is in `TEST_ONLY_APP_STRINGS`, which the packaged-app marker check reads),
//   - Linux, `CI=true`, and the workflow's own `MOSS_TEST_VISIBLE_ON_XVFB=1` (set in no script a person runs),
//   - the display really is a virtual one: the process listening on the display's X socket is `Xvfb` (asked of the OS, `ss -xlp`).
// Pure, so Bun tests it (test/xvfb-visible.test.ts); the one probe is `xServerNow`.

import { spawnSync } from "node:child_process";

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

/** The same, asked of the OS now. */
export function xServerNow(display = process.env.DISPLAY ?? ""): string | undefined {
  try { return xServerOf(spawnSync("ss", ["-xlp"], { encoding: "utf8", timeout: 5000 }).stdout ?? "", display); } catch { return undefined; }
}

export function visibleOnXvfb(input: { platform: NodeJS.Platform; env: Readonly<Record<string, string | undefined>>; server: () => string | undefined }): VisibleDecision {
  if (input.env.MOSS_TEST_VISIBLE_ON_XVFB !== "1") return { on: false, line: undefined };
  const stay = (why: string): VisibleDecision => ({ on: false, line: `window: visible-on-xvfb asked for but not taken (${why}); the windows stay as a headless run has them` });
  if (input.platform !== "linux") return stay("not Linux");
  if (input.env.CI !== "true") return stay("CI is not true");
  const display = input.env.DISPLAY ?? "";
  if (display === "") return stay("no DISPLAY");
  const server = input.server();
  if (server !== "Xvfb") return stay(`the server on ${display} is ${server === undefined ? "not known" : server}, not Xvfb`);
  return { on: true, line: `window: visible-on-xvfb: ${display} is served by Xvfb; the windows are real visible ones` };
}

/** The host's surfaces this mode makes visible: the island and the pill (by their ids in the plugin's entry), and no other. Any other window of the host
 *  that is shown still fails the "shown while headless" check. */
export function visibleSurface(on: boolean, surfaceId: string | undefined): boolean {
  return on && (surfaceId === "island" || surfaceId === "pill");
}
