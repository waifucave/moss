// Whether somebody uses this computer (`app.atDesk`), by the system's idle time and lock.
import { expect, test } from "bun:test";
import { AtDesk, AWAY_AFTER_S } from "../src/main/at-desk";

test("there while the computer was used in the last two minutes and isn't locked; a run nobody sits at says no", () => {
  for (const os of ["darwin", "win32"]) {
    const at = new AtDesk(os);
    expect([at.active(0, false), at.active(AWAY_AFTER_S - 1, false), at.active(AWAY_AFTER_S, false), at.active(0, true), at.active(undefined, false)]).toEqual([true, true, false, false, false]);
  }
});

test("a Linux desktop that always says 0 counts as empty, until it has said more once", () => {
  const at = new AtDesk("linux");
  expect([at.active(0, false), at.active(0, false), at.active(7, false), at.active(0, false), at.active(500, false)]).toEqual([false, false, true, true, false]);
});
