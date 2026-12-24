// The Windows launcher's cache: main keeps it for every branch (windows-launcher.yml), so the key has to be one and the same wherever it is read, and every
// place that reads it still compares the file with the pinned digest.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = join(import.meta.dir, "../../../.github/workflows");
type Step = { name?: string; id?: string; uses?: string; run?: string; with?: Record<string, string>; env?: Record<string, string> };

test("one key wherever the launcher is restored, main's own workflow among them, and its digest checked right after", () => {
  const places: string[] = [], keys = new Set<string>();
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".yml"))) {
    const { jobs } = Bun.YAML.parse(readFileSync(join(dir, f), "utf8")) as { jobs: Record<string, { steps?: Step[] }> };
    for (const [id, job] of Object.entries(jobs)) for (const [i, s] of (job.steps ?? []).entries()) {
      if (s.with?.path !== "vendor/srt-win/srt-win.exe" || !s.uses?.startsWith("actions/cache")) continue;
      places.push(`${f}:${id}`);
      keys.add(s.with.key!);
      const next = job.steps![i + 1]!;
      expect([f, id, next.run, next.env?.LAUNCHER_CACHE_HIT]).toEqual([f, id, "scripts/ci/windows-fence/build-launcher.ps1", "${{ steps.launcher-cache.outputs.cache-hit }}"]);
    }
  }
  expect([...keys]).toHaveLength(1);
  expect(places).toEqual(expect.arrayContaining(["windows-launcher.yml:launcher", "windows-fence.yml:e2e", "windows-fence.yml:standard-user", "ci.yml:computers-windows", "ci.yml:computers-windows-packaged"]));
});
