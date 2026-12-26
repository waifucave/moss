// A project's memory folder can be made on every system, Windows too (this folder's rows run there; `test/agent`'s don't): until 2026-12-25 its name kept the drive's
// colon there, no session had one, and each start said "no memory folder". On Windows it is the runtime's own name for the project, so there is one and not two.
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compatibilityKeys } from "@waifucave/clover-agent-sdk";
import { memoryDirFor, memoryProjectKeyFor } from "../../src/agent/memory-dir";

test("a project's memory folder is made; on Windows under the name the runtime gives the project", () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "moss-memory-home-"))), project = realpathSync(mkdtempSync(join(tmpdir(), "moss-memory-shop-")));
  Bun.spawnSync(["git", "init", "-q"], { cwd: project });
  const folder = memoryDirFor(project, { mossHome: home });
  mkdirSync(folder, { recursive: true });
  expect(statSync(folder).isDirectory()).toBe(true);
  if (process.platform === "win32") expect(memoryProjectKeyFor(project, { mossHome: home })).toBe(compatibilityKeys(project).memoryProjectKey);
});
