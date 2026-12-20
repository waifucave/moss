// WinFsp's credit in the user docs (content/docs/computers.md), in the pinned words and with a link to its repository, as
// its open-source exception asks (packages/core/src/mount/winfsp-pin.ts).
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { WINFSP_CREDIT, WINFSP_REPOSITORY } from "../../../packages/core/src/mount/winfsp-pin";

test("the environments page credits WinFsp and links its repository", () => {
  const page = readFileSync(join(import.meta.dir, "..", "content", "docs", "computers.md"), "utf8");
  expect(page).toContain(WINFSP_CREDIT);
  expect(page).toContain(`](${WINFSP_REPOSITORY})`);
});
