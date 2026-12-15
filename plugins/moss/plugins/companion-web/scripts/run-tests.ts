// Runs each test file in its own bun process, and fails if any did.
//
// Two files here use node-datachannel and each ends with its `cleanup()`, which shuts libdatachannel's global state
// down (its thread pool, usrsctp, the DTLS setup). In one process the second file then starts its peers on a library
// that was shut down under it: on a Windows runner ICE connected and DTLS/SCTP stayed at "connecting" until the
// 20 s limit ("the data channel did not open"). The product never calls `cleanup()`; only these test files do, so the
// fix is in how they run: one process per file, each ending with its own cleanup.
import { readdirSync } from "node:fs";
import { join } from "node:path";

const dir = join(import.meta.dir, "..", "test");
const files = readdirSync(dir).filter((f) => f.endsWith(".test.ts")).sort();
let failed = 0;
for (const file of files) {
  const run = Bun.spawnSync([process.execPath, "test", join("test", file)], { cwd: join(import.meta.dir, ".."), stdout: "inherit", stderr: "inherit" });
  if (run.exitCode !== 0) failed++;
}
process.exit(failed === 0 ? 0 : 1);
