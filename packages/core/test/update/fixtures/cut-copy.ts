// Places the engine of an app's folder and is gone in the middle of its `at`-th file, as a copy the app stopped waiting for is.
import { copyFileSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { locateEngineIn, placeEngine } from "../../../src/update/engine-copy";

const [home, dir, release, at] = process.argv.slice(2) as [string, string, string, string];
let n = 0;
placeEngine(home, { ...locateEngineIn(dir, "linux")!, root: dir }, { release, from: dir }, "linux", undefined, undefined, {
  rename: renameSync, remove: (p) => rmSync(p, { recursive: true, force: true }),
  copy(from, to) {
    if (++n < Number(at)) return copyFileSync(from, to);
    writeFileSync(to, readFileSync(from).subarray(0, 3));
    process.kill(process.pid, "SIGKILL");
    for (;;) { /* until it is gone */ }
  },
});
