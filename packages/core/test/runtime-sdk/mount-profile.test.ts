// The macOS profile entries for a session's mounts (src/runtime-sdk/turn-loop/mount-profile.ts): other callers denied
// every session's <scratch>/home/; the session's own command denied writes there unless it holds a grant, then only
// under F. Judged with the runtime's own glob rendering (`denyRegex`).
import { describe, expect, test } from "bun:test";
import { denyRegex } from "../../src/fence/sandbox-settings";
import { otherSessionsMountDenies, ownMountWriteDenies } from "../../src/runtime-sdk/turn-loop/mount-profile";

const denied = (globs: readonly string[], path: string) => globs.some((g) => denyRegex(g, "macos").test(path));
const point = "/Users/me/.moss/bots/luna/scratch/home/Studio";

describe("the session's own command", () => {
  test("no grant: the whole mount is write-denied (reads stay)", () => {
    const d = ownMountWriteDenies([{ point }], "darwin");
    expect(denied(d, `${point}/Projects/app/a.txt`)).toBe(true);
    expect(denied(d, point)).toBe(true);
  });

  test("a grant for F: writes under F only; F's siblings, its parents' siblings and names that start like F are denied", () => {
    const F = `${point}/Projects/app`;
    const d = ownMountWriteDenies([{ point, granted: F }, { point: point.replace("Studio", "Laptop") }], "darwin");
    expect(denied(d, `${F}/a.txt`)).toBe(false);
    expect(denied(d, `${F}/deep/er/b.txt`)).toBe(false);
    for (const p of [`${point}/Projects/other/x`, `${point}/Projects/app2/x`, `${point}/Projects/ap`, `${point}/Documents/x`, `${point}/x.txt`, `${point.replace("Studio", "Laptop")}/Projects/app/a.txt`]) {
      expect([p, denied(d, p)]).toEqual([p, true]);
    }
  });

  test("a grant outside the mount gives nothing", () => {
    expect(ownMountWriteDenies([{ point, granted: "/elsewhere" }], "darwin")).toEqual([point]);
  });
});

describe("every other caller", () => {
  test("each other session's home/ is denied for reads and writes; their scratch's other files are not touched by this", () => {
    const d = otherSessionsMountDenies(["/Users/me/.moss/bots/luna/scratch", "/Users/me/.moss/bots/sol/scratch"]);
    expect(denied(d.denyRead, `${point}/x`)).toBe(true);
    expect(denied(d.denyWrite, "/Users/me/.moss/bots/sol/scratch/home/Laptop/y")).toBe(true);
    expect(denied(d.denyRead, "/Users/me/.moss/bots/luna/scratch/notes.md")).toBe(false);
  });
});
