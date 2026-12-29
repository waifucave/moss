import { expect, test } from "bun:test";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "./helpers/run-cli";

// A flag a command doesn't know was passed over, and the command did something else than the person asked: `doctor --repiar`
// looked and said nothing was wrong, `routines create --polcy plan` made a routine at another level, and `trust --lst` trusted
// a folder of that name.
test.each([
  [["doctor", "--repiar", "rebuild-index"], "usage: moss doctor"],
  [["doctor", "--repair", "rebuild-index", "now"], "usage: moss doctor"],
  [["routines", "create", "0 9 * * *", "--polcy", "plan", "--", "hi"], "usage: moss routines create"],
  [["routines", "create", "0 9 * * *", "--policy", "plan", "twice", "--", "hi"], "usage: moss routines create"],
  [["trust", "--lst"], "usage: moss trust"],
  [["trust", "one", "two"], "usage: moss trust"],
  [["migrate", "--sdk-home", "--stauts"], "unknown option --stauts"],
  [["migrate-project", "--ye"], "unknown option --ye"],
])("moss %p is refused", async (args, says) => {
  const r = await runCli(args);
  expect(r.err).toContain(says);
  expect(r.out).toBe("");
  expect(r.code).toBe(1);
}, 30_000);

test("moss trust takes a folder that is there, and nothing else", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "moss-trust-"));
  writeFileSync(join(cwd, "a file"), "");
  expect((await runCli(["trust", "日本 語"], { cwd })).err).toContain("日本 語 doesn't exist");
  expect((await runCli(["trust", "a file"], { cwd })).err).toContain("a file isn't a folder");
}, 30_000);

test("moss migrate-project says when the folder isn't there", async () => {
  const r = await runCli(["migrate-project", "nowhere"]);
  expect(r.err).toContain("nowhere doesn't exist");
  expect(r.code).toBe(1);
}, 30_000);
