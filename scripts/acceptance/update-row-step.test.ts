// The feed the update row's app reads (update-row-step.ts): every system's update file under both channels, good under the run's own key.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyFeed } from "../../packages/update-feed/src/index";
import { writeFeed } from "./update-row-step";

const dir = mkdtempSync(join(tmpdir(), "moss-update-row-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("each update file names a download that is there and is signed under the run's key, which stays out of what is served", () => {
  const feed = writeFeed(dir);
  const names = readdirSync(feed.dir), files = names.filter((n) => n.endsWith(".yml"));
  expect(files.sort()).toEqual(["beta-linux-arm64.yml", "beta-linux.yml", "beta-mac.yml", "beta.yml", "latest-linux-arm64.yml", "latest-linux.yml", "latest-mac.yml", "latest.yml"]);
  for (const f of files) {
    const bytes = new Uint8Array(readFileSync(join(feed.dir, f)));
    expect([f, verifyFeed(f, bytes, readFileSync(join(feed.dir, `${f}.sig`), "utf8"), feed.key)]).toEqual([f, { ok: true }]);
    expect(names).toContain(/^path: (\S+)$/m.exec(new TextDecoder().decode(bytes))![1]!);
  }
  expect(names.some((n) => n.includes("key"))).toBe(false);
});
