// An engine that has said it stopped writes nothing more into its home: not a catalog, a note of what an adapter
// answered, a record a start still under way was making. Stopped at once after the start, and a little later, the
// home's tree is the same a while after the stop as the moment it resolved.
import { describe, expect, test } from "bun:test";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileSecretStore } from "../src/auth/secret-store";
import { startDaemon } from "../src/daemon";

/** Every path under `dir` with its size and modified time: what a late write would change. */
function treeOf(dir: string, rel = ""): string[] {
  const out: string[] = [];
  let entries: import("node:fs").Dirent[];
  try { entries = readdirSync(join(dir, rel), { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const r = join(rel, e.name);
    let stamp = "";
    try { const s = lstatSync(join(dir, r)); stamp = `${s.size}@${s.mtimeMs}`; } catch { stamp = "gone"; }
    out.push(`${r} ${e.isDirectory() ? "dir" : stamp}`);
    if (e.isDirectory()) out.push(...treeOf(dir, r));
  }
  return out.sort();
}

describe.skipIf(process.platform === "win32")("a stopped engine's home", () => {
  for (const afterStartMs of [0, 150]) {
    test(`stays as it was when stop() resolved, for a while after (stopped ${afterStartMs} ms after the start)`, async () => {
      const home = mkdtempSync(join(tmpdir(), "moss-quiet-"));
      try {
        mkdirSync(home, { recursive: true });
        writeFileSync(join(home, "settings.json"), JSON.stringify({ titles: { enabled: false } }));
        const daemon = await startDaemon({ home, secrets: new FileSecretStore(join(home, "test-secrets")), agentProvider: null });
        if (afterStartMs > 0) await Bun.sleep(afterStartMs);
        const t0 = performance.now();
        await daemon.stop();
        // The stop does not sit out the bound a start under way is given: the plugin side's start ends with it.
        expect(performance.now() - t0).toBeLessThan(4_500);
        const settled = treeOf(home);
        await Bun.sleep(1_500);
        const later = treeOf(home);
        expect(later.filter((l) => !settled.includes(l))).toEqual([]);
        expect(settled.filter((l) => !later.includes(l))).toEqual([]);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    }, 60_000);
  }
});
