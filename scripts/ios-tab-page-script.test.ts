// The iPhone's copy of the Browser plugin's page script is byte for byte what the generator writes from the plugin's own
// source: a change to `plugins/moss/plugins/browser/src/page.ts` (or its secure-field tokens) that isn't regenerated fails here.
//   scripts/pinned-bun apps/ios/Scripts/gen-tab-page-script.ts   regenerates it
// It sits here so `scripts · linux` (ci.yml: `platform-tests.ts --root scripts`) runs it; that job runs when apps/ios/ or plugins/ change.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { source } from "../apps/ios/Scripts/gen-tab-page-script";
import { SECURE_AUTOCOMPLETE } from "../plugins/moss/plugins/browser/src/floor";

const committed = join(import.meta.dir, "../apps/ios/Packages/MossPhoneKit/Sources/MossPhoneKit/Resources/tab-page-script.js");

test("the committed page script is the generator's output, byte for byte", () => {
  expect(readFileSync(committed, "utf8")).toBe(source());
});

test("the generated script carries the desktop's secure-field tokens and runs as a function of (op, base, args)", () => {
  const text = source();
  for (const t of SECURE_AUTOCOMPLETE) expect(text).toContain(JSON.stringify(t));
  // It is one expression; evaluated, it is a function the web view calls.
  const f = (0, eval)(text) as unknown;
  expect(typeof f).toBe("function");
});
