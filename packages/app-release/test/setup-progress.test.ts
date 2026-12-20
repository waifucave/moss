import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setupProgress } from "../src/setup-progress";

test("a skipped step is resumable and only a finished guide counts for its sibling", () => {
  const home = mkdtempSync(join(tmpdir(), "daybreak-"));
  try {
    const moss = setupProgress(home, "moss");
    moss.save("level");
    moss.save("not a checkpoint");
    expect(setupProgress(home, "moss").current).toBe("level");
    expect(setupProgress(home, "code").shared).toBe(false);
    moss.save("finished");
    const code = setupProgress(home, "code");
    expect(code.shared).toBe(true);
    code.save("done");
    expect(setupProgress(home, "code").shared).toBe(false);
    expect(setupProgress(home, "moss").current).toBe("finished");
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test("updates and interrupted checkpoints never masquerade as a new second app", () => {
  const home = mkdtempSync(join(tmpdir(), "daybreak-update-"));
  try {
    mkdirSync(join(home, "apps"));
    writeFileSync(join(home, "apps", "moss.json"), "{}");
    const fresh = setupProgress(home, "code");
    expect(fresh.shared).toBe(true);
    fresh.save("inherit");
    expect(fresh.shared).toBe(false);
    writeFileSync(join(home, "apps", "code.json"), "{}");
    fresh.save("finished");
    expect(setupProgress(home, "moss").shared).toBe(false);
    setupProgress(home, "moss").save("done");
    const updated = setupProgress(home, "moss");
    expect(updated.current).toBe("done");
    expect(updated.shared).toBe(false);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
