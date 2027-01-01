// Winter Phase 9c (P9c-2): the new `#.###.#` version scheme. Pure logic only — no shell-outs, no
// real releases — mirrors release-lib.test.ts's own posture for the rest of the release pipeline.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HELPER_VERSION_MARKER, readHelperVersion } from "./computer-helper-lib";
import { FORMAT, nextVersion, OTHER_PKG_DIRS, PKGS, readCanonical, ROOT, semverTwin, stampBunLock, stampInfoPlist, stampProjectYml, versionTo, MOSS_INFO_PLISTS } from "./version-lib";

const temps: string[] = [];
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});
function tempVersionFile(content: string): string {
  const dir = mkdtempSync(join(tmpdir(), "moss-version-lib-test-"));
  temps.push(dir);
  const path = join(dir, "VERSION");
  writeFileSync(path, content);
  return path;
}

describe("FORMAT", () => {
  for (const v of ["0.111.0", "0.112.9", "1.000.0"]) {
    test(`accepts ${v}`, () => {
      expect(FORMAT.test(v)).toBe(true);
    });
  }
  for (const v of ["0.2.014", "0.111.10", "0.11.0"]) {
    test(`rejects ${v}`, () => {
      expect(FORMAT.test(v)).toBe(false);
    });
  }
});

describe("semverTwin", () => {
  test("is identity for the new #.###.# scheme", () => {
    expect(semverTwin("0.111.0")).toBe("0.111.0");
  });
  test("still strips leading zeros in the feature group (semver's own constraint)", () => {
    expect(semverTwin("1.000.0")).toBe("1.0.0");
  });
  test("throws on a non-canonical input", () => {
    expect(() => semverTwin("0.2.014")).toThrow(/not a canonical version/);
  });
});

describe("readCanonical", () => {
  test("error text names #.###.# on a malformed VERSION file (old #.#.### scheme)", () => {
    const path = tempVersionFile("0.2.014\n");
    expect(() => readCanonical(path)).toThrow(/#\.###\.#/);
  });
  test("a well-formed #.###.# VERSION file round-trips", () => {
    const path = tempVersionFile("0.111.0\n");
    expect(readCanonical(path)).toBe("0.111.0");
  });
  test("trims trailing whitespace/newline", () => {
    const path = tempVersionFile("0.111.0\n\n");
    expect(readCanonical(path)).toBe("0.111.0");
  });
  test("the real repo VERSION file is itself canonical", () => {
    expect(FORMAT.test(readCanonical())).toBe(true);
  });
});

describe("nextVersion", () => {
  test("0.111.0 --patch -> 0.111.1", () => {
    expect(nextVersion("0.111.0", "--patch")).toBe("0.111.1");
  });
  test("0.111.9 --patch throws naming --feature", () => {
    expect(() => nextVersion("0.111.9", "--patch")).toThrow(/--feature/);
  });
  test("0.111.3 --feature -> 0.112.0", () => {
    expect(nextVersion("0.111.3", "--feature")).toBe("0.112.0");
  });
  test("0.999.0 --feature throws naming --major", () => {
    expect(() => nextVersion("0.999.0", "--feature")).toThrow(/--major/);
  });
  test("0.111.3 --major -> 1.000.0", () => {
    expect(nextVersion("0.111.3", "--major")).toBe("1.000.0");
  });
  test("--minor throws pointing at --feature, not the generic unknown-mode message", () => {
    expect(() => nextVersion("0.111.0", "--minor")).toThrow(/use --feature/);
  });
  test("an unrecognized mode throws the generic usage message", () => {
    expect(() => nextVersion("0.111.0", "--bogus")).toThrow(/--patch \| --feature \| --major/);
  });
  test("a non-canonical current version throws before considering the mode", () => {
    expect(() => nextVersion("0.2.014", "--patch")).toThrow(/#\.###\.#/);
  });
});

describe("--to: an exact target (lane RL: 0.124.0 to 1.111.1 is no sequence of the three modes)", () => {
  test("takes a canonical, strictly newer version", () => {
    expect(versionTo("0.124.0", "1.111.1")).toBe("1.111.1");
    expect(versionTo("1.111.1", "1.111.2")).toBe("1.111.2");
    expect(versionTo("1.111.9", "1.112.0")).toBe("1.112.0");
  });
  test("refuses the same version, an older one, and a version off the #.###.# form", () => {
    expect(() => versionTo("1.111.1", "1.111.1")).toThrow(/not newer/);
    expect(() => versionTo("1.111.1", "1.110.9")).toThrow(/not newer/);
    expect(() => versionTo("1.111.1", "0.999.9")).toThrow(/not newer/);
    expect(() => versionTo("1.111.1", "1.111.10")).toThrow(/#\.###\.#/);
    expect(() => versionTo("1.111.1", undefined)).toThrow(/#\.###\.#/);
    expect(() => versionTo("0.2.014", "1.111.1")).toThrow(/#\.###\.#/);
  });
});

describe("what a bump stamps", () => {
  test("every package.json in the workspace that carries the release's version is one the sync stamps, both apps among them", () => {
    const stamped = new Set([...PKGS.map((p) => `packages/${p}`), ...OTHER_PKG_DIRS]);
    expect(stamped.has("apps/desktop") && stamped.has("apps/moss")).toBe(true);
    const release = semverTwin(readCanonical());
    const carrying: string[] = [];
    for (const group of ["apps", "packages"]) {
      for (const d of readdirSync(join(ROOT, group))) {
        let pkg: { version?: string };
        try { pkg = JSON.parse(readFileSync(join(ROOT, group, d, "package.json"), "utf8")); } catch { continue; }
        if (pkg.version === release) carrying.push(`${group}/${d}`);
      }
    }
    expect(carrying.filter((d) => !stamped.has(d))).toEqual([]);
    for (const d of stamped) expect(carrying).toContain(d);
  });
});

describe("stamping the apple sources", () => {
  test("project.yml: EVERY MOSS target is stamped, not just the first — but never the helper's marked lines (its own version)", () => {
    const yml = readFileSync(join(ROOT, "apple", "Winter", "project.yml"), "utf8");
    const count = (text: string, re: RegExp) => [...text.matchAll(re)].length;
    // Winter Headless (MOSS's version) and the Computer Use helper (its own, marked).
    expect(count(yml, /CFBundleShortVersionString: "[^"]*"/g)).toBe(2);
    const stamped = stampProjectYml(yml, "9.999.9");
    expect(count(stamped, /CFBundleShortVersionString: "9\.999\.9"/g)).toBe(1);
    expect(count(stamped, /CFBundleVersion: "9\.999\.9"/g)).toBe(1);
    const helper = readHelperVersion();
    expect(stamped).toContain(`CFBundleShortVersionString: "${helper}" ${HELPER_VERSION_MARKER}`);
    expect(stamped).toContain(`CFBundleVersion: "${helper}" ${HELPER_VERSION_MARKER}`);
    expect(stamped.replaceAll("9.999.9", readCanonical())).toBe(yml);
  });

  test("every generated Info.plist in apple/Winter/Support that carries MOSS's version is stamped — Winter Headless's too", () => {
    const support = join(ROOT, "apple", "Winter", "Support");
    const carriers = readdirSync(support).filter((f) => f.endsWith(".plist")).filter((f) =>
      new RegExp(`<key>CFBundleShortVersionString</key>\\s*<string>${readCanonical().replaceAll(".", "\\.")}</string>`).test(readFileSync(join(support, f), "utf8")));
    expect(carriers.sort()).toEqual([...MOSS_INFO_PLISTS].sort());
    expect(MOSS_INFO_PLISTS).toContain("WinterHeadless-Info.plist");
  });

  test("the helper's generated Info.plist carries the helper's OWN version (apple/ComputerUse/VERSION), not MOSS's", () => {
    const plist = readFileSync(join(ROOT, "apple", "ComputerUse", "WinterComputerUse", "Support", "Info.plist"), "utf8");
    expect(plist).toMatch(new RegExp(`<key>CFBundleShortVersionString</key>\\s*<string>${readHelperVersion().replaceAll(".", "\\.")}</string>`));
    expect(plist).toMatch(new RegExp(`<key>CFBundleVersion</key>\\s*<string>${readHelperVersion().replaceAll(".", "\\.")}</string>`));
    const stamped = stampInfoPlist(plist, "9.999.9");
    expect(stamped).toMatch(/<key>CFBundleShortVersionString<\/key>\s*<string>9\.999\.9<\/string>/);
  });
});

test("bun.lock carries the same version for each stamped package, and a stamp changes those lines alone", () => {
  const lock = readFileSync(join(ROOT, "bun.lock"), "utf8"), now = semverTwin(readCanonical());
  expect(stampBunLock(lock, now)).toBe(lock);
  const next = stampBunLock(lock, "9.999.9").split("\n"), before = lock.split("\n");
  const changed = next.flatMap((l, i) => (l === before[i] ? [] : [l.trim()]));
  expect(changed).toEqual(Array.from({ length: PKGS.length + OTHER_PKG_DIRS.length }, () => '"version": "9.999.9",'));
});
