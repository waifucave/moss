// An update's new engine asked for its own word with the loop turning (update/engine-copy.ts), for real: a small script in its place. Temp folders only.
import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { locateEngineIn, verifyBundleEngineAsync, type CopyPolicy } from "../../src/update/engine-copy";
import { writeSidecars } from "./fixtures/sidecars";

const root = mkdtempSync(join(tmpdir(), "moss-update-word-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
function bundle(release: string, platform: NodeJS.Platform, engine = `#!/bin/sh\necho "moss ${release}"\n`): string {
  const dir = join(root, `app${n++}`), src = locateEngineIn(dir, platform)!;
  mkdirSync(src.tree, { recursive: true });
  mkdirSync(dirname(src.binary), { recursive: true });
  writeFileSync(src.binary, engine);
  chmodSync(src.binary, 0o755);
  writeSidecars(dirname(src.binary), release);
  return dir;
}
const homeOf = (): string => { const h = join(root, `home${n++}`); mkdirSync(join(h, "bin"), { recursive: true }); return h; };
const said = (p: Promise<unknown>): Promise<string> => p.then(() => "accepted", (e: Error) => e.message);

test.skipIf(process.platform === "win32")("a real program's own word, with the loop turning: the right release is taken, another one and a silent one are refused", async () => {
  const linux: CopyPolicy = { platform: "linux", profile: "dist", developerId: false, records: () => [] };
  let turns = 0, on = true;
  const tick = (): void => { turns++; if (on) setTimeout(tick, 5); };
  setTimeout(tick, 5);
  await verifyBundleEngineAsync(homeOf(), bundle("1.1.0", "linux", `#!/bin/sh\nsleep 0.3\necho "moss 1.1.0"\n`), "1.1.0", linux);
  on = false;
  expect(turns).toBeGreaterThan(10);
  expect(await said(verifyBundleEngineAsync(homeOf(), bundle("1.0.9", "linux"), "1.1.0", linux))).toBe('the engine copy says "moss 1.0.9", not release 1.1.0');
  expect(await said(verifyBundleEngineAsync(homeOf(), bundle("1.1.0", "linux", "#!/bin/sh\nexit 1\n"), "1.1.0", linux))).toBe("the engine copy says nothing, not release 1.1.0");
  expect(await said(verifyBundleEngineAsync(homeOf(), bundle("1.1.0", "linux", "no program"), "1.1.0", linux))).toBe("the engine copy says nothing, not release 1.1.0");
});
