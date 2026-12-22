// The iPhone's copy of the built-in browser's page script is byte for byte what the generator writes from the core's
// own source: a change to `packages/core/src/browser/phone-page.ts` (or its secure-field tokens) that isn't regenerated fails here.
//   scripts/pinned-bun apps/ios/Scripts/gen-tab-page-script.ts   regenerates it
// It sits here so `scripts · linux` (ci.yml: `platform-tests.ts --root scripts`) runs it; that job runs when apps/ios/ or packages/ change.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { source } from "../apps/ios/Scripts/gen-tab-page-script";
import { SECURE_AUTOCOMPLETE } from "../packages/core/src/computer-use/browser/page-runtime/rules";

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
