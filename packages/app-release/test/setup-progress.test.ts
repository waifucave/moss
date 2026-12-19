import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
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
