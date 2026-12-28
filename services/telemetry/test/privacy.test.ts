import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { privacyFields } from "../../shared/telemetry";

test("the public privacy table is the exact field list used at both ends", () => {
  const page = readFileSync(new URL("../../site/content/docs/privacy.md", import.meta.url), "utf8");
  expect(page.split("### Report fields\n\n")[1]?.split("\n\n")[0]).toBe(privacyFields());
});
