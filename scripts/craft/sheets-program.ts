// One launch of the program from this platform's Office pin, on a fresh workbook on a GitHub runner.
import { readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { hostShipTarget } from "../../packages/core/src/registry/ship";
import { BUILD_FILE, fetchDeclared, parseBuildFile } from "../release/plugin-staging";
import { hasCommentAuthor } from "./office-author";

if (import.meta.main) {
  const target = hostShipTarget();
  if (!process.env.GITHUB_ACTIONS || !process.env.RUNNER_TEMP || !target || target !== process.argv[2]) throw new Error("Expected the requested GitHub runner");
  const unit = resolve(import.meta.dir, "../../plugins/office");
  const build = parseBuildFile(readFileSync(join(unit, BUILD_FILE), "utf8"), "office");
  const pin = build.fetch[target]?.find(x => x.into === "editors/gridcraft-cli");
  if (!pin) throw new Error(`No Sheets program for ${target}`);
  const dir = await fetchDeclared(unit, pin);
  for (const notice of ["NOTICE", "NOTICE-THIRD-PARTY.txt", "MOSS-NOTICE.txt", "OFL-Carlito.txt", "OFL-inter.txt"]) {
    if (!statSync(join(dir, notice)).size) throw new Error(`Empty ${notice}`);
  }
  const exe = join(dir, process.platform === "win32" ? "gridcraft-cli.exe" : "gridcraft-cli");
  const file = join(process.env.RUNNER_TEMP, "signed.xlsx");
  const comment = { cell: "B2", text: "Check the total", author: "MOSS" };
  const result = Bun.spawnSync([exe, "run", "--cmd", "review.newComment=" + JSON.stringify(comment), "--out", file], { cwd: process.env.RUNNER_TEMP });
  if (result.exitCode !== 0) throw new Error(`Sheets exited ${result.exitCode}: ${result.stderr.toString().slice(0, 300)}`);
  if (!hasCommentAuthor(readFileSync(file), comment.author, comment.text)) throw new Error("The workbook did not keep the signed comment");
  console.log(`${target} ${pin.sha256} verified, notices present, program started and signed B2 as MOSS`);
}
