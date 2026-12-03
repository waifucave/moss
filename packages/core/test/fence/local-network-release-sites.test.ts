// The invariant (`fence/session-network.ts`): no descriptor of a session's namespace closes while any runtime that received its number can still
// spawn. It holds by construction because a hold has exactly two ways back, and both are in ONE place per driver: the runtime process's exit, and an
// open that settled with no process. This row keeps it that way: no other site in either driver gives a hold back (a stop, a release, an eviction,
// an `endAll` or a reopen release nothing), and none of the earlier release mechanisms comes back.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const src = (rel: string): string => readFileSync(join(import.meta.dir, "..", "..", "src", rel), "utf8");
const count = (text: string, needle: string): number => text.split(needle).length - 1;

test("each driver gives a namespace hold back at exactly two sites: the runtime process's exit, and an open that settled with no process", () => {
  const bot = src("runtime-sdk/turn-loop/driver.ts"), code = src("runtime-sdk/session-driver.ts");
  expect(count(bot, "localNetwork?.close(")).toBe(2);
  expect(count(code, "localNetwork?.close(")).toBe(2);
  // The bot driver's two: the settled open (`#ensureOpen`), and the exit of the process it claimed it for.
  expect(bot).toMatch(/finally \{\s*if \(lease !== undefined && !lease\.claimed\) this\.#d\.localNetwork\?\.close\(/);
  expect(bot).toMatch(/void proc\.exited\.then\(give, give\)/);
  expect(code).toMatch(/openSettled: \(\) => \{[^}]*!l\.claimed\) deps\.localNetwork\?\.close\(/);
  expect(code).toMatch(/void proc\.exited\.then\(give, give\)/);
});

test("none of the earlier release mechanisms is back: no let-go by stop, release or eviction; no `released` flag; no quiet()", () => {
  for (const file of ["runtime-sdk/turn-loop/driver.ts", "runtime-sdk/session-driver.ts", "runtime-sdk/moss-session.ts"]) {
    const text = src(file);
    for (const gone of ["letGoWhenQuiet", "releaseWhenQuiet", "releaseNet", "netHold", "netOwner", ".released", "quiet()"]) expect(`${file}: ${text.includes(gone) ? gone : ""}`).toBe(`${file}: `);
  }
});
