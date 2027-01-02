// An update's new engine asked for its own word on Windows (update/engine-copy.ts): started beside the engine's main thread. Temp folders only.
import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { locateEngineIn, verifyBundleEngineAsync, type CopyPolicy } from "../../../src/update/engine-copy";
import { writeSidecars } from "../../update/fixtures/sidecars";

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

// This row's engine is a copy of the Bun it runs on, which says its version and no more.
test.skipIf(process.platform !== "win32")("on Windows a real program answers from beside the main thread, and its word decides", async () => {
  const dir = bundle("1.1.0", "win32");
  writeFileSync(locateEngineIn(dir, "win32")!.binary, readFileSync(process.execPath));
  const win: CopyPolicy = { platform: "win32", profile: "dist", developerId: false, records: () => [] };
  expect(await said(verifyBundleEngineAsync(homeOf(), dir, "1.1.0", win))).toBe(`the engine copy says "${Bun.version}", not release 1.1.0`);
  expect(await said(verifyBundleEngineAsync(homeOf(), bundle("1.1.0", "win32", "no program"), "1.1.0", win))).toBe("the engine copy says nothing, not release 1.1.0");
}, 60_000);
