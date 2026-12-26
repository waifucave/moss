import { describe, expect, test } from "bun:test";
import { collect, coreFiles, CORE_LEGS, GROUPS, LEGS, legsFor, resultOf, shareOf, type Result } from "./round";

const green = (files: string[]): Result[] => GROUPS.map((g) => ({ group: g.name, exit: 0, pass: 3, skip: 0, fail: 0, failed: [], seconds: 1, ...(g.core === undefined ? {} : { files: shareOf(files, g.core) }) }));
const FILES = Array.from({ length: 21 }, (_, i) => `./test/a${i}.test.ts`);

describe("a round on GitHub", () => {
  test("holds what the round on the Mac held: 15 types, 24 test groups, 7 more", () => {
    const names = GROUPS.map((g) => g.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names.filter((n) => n.startsWith("types ")).length).toBe(15);
    const more = ["rename", "site", "browser-view", "web", "sign-in", "services", "generate"];
    expect(names.filter((n) => more.includes(n)).length).toBe(7);
    expect(names.length - 15 - 7).toBe(24);
    expect(LEGS.filter((l) => l.on === "linux").every((l) => l.groups.every((g) => g.name.startsWith("types ")))).toBe(true);
  });

  test("the core's files: beside a changed source, reading it, changed themselves, and the ones that always run", () => {
    const tree: Record<string, string[]> = {
      "packages/core/src/sync/tests": ["packages/core/src/sync/tests/keys.test.ts", "packages/core/src/sync/tests/helper.ts", "packages/core/src/sync/tests/big.e2e.test.ts"],
      "packages/core/test/sync": ["packages/core/test/sync/old.test.ts"],
      "packages/core/test/approvals": ["packages/core/test/approvals/card.test.ts"],
    };
    const files = coreFiles(["packages/core/src/sync/keys.ts", "packages/core/src/index.ts", "packages/core/test/own.test.ts", "apps/moss/test/x.test.ts"],
      ["packages/core/test/reads.test.ts"], (p) => tree[p] ?? []);
    expect(files).toEqual(["./src/sync/tests/keys.test.ts", "./test/approvals/card.test.ts", "./test/own.test.ts", "./test/reads.test.ts", "./test/sync/old.test.ts"]);
  });

  test("every core file is in exactly one leg", () => {
    const shares = Array.from({ length: CORE_LEGS }, (_, k) => shareOf(FILES, k));
    expect(shares.flat().sort()).toEqual([...FILES].sort());
  });

  test("a small change takes fewer Macs, with every group still in exactly one leg", () => {
    const macs = (n: number) => legsFor(n).filter((l) => l.on === "mac").length;
    expect([macs(144), macs(352), macs(1103)]).toEqual([4, 6, 10]);
    for (const n of [144, 352, 1103]) expect(legsFor(n).flatMap((l) => l.groups.map((g) => g.name)).sort()).toEqual(GROUPS.map((g) => g.name).sort());
  });

  test("is green only when every group has run and is green", () => {
    expect(collect(green(FILES), FILES).wrong).toEqual([]);
    expect(collect(green(FILES).filter((r) => r.group !== "apps/moss"), FILES).wrong).toEqual(["apps/moss: no result, so it has not run"]);
    expect(collect(green(FILES).map((r) => (r.group === "c3" ? { ...r, exit: 1, fail: 1 } : r)), FILES).wrong).toEqual(["c3: red"]);
    expect(collect(green(FILES).map((r) => (r.group === "web" ? { ...r, pass: 0 } : r)), FILES).wrong).toEqual(["web: green, but not one test ran"]);
    expect(collect(green(FILES), [...FILES, "./test/new.test.ts"]).wrong).toEqual(["1 core test files ran nowhere: ./test/new.test.ts"]);
    expect(collect([], FILES).wrong.length).toBe(GROUPS.length + 1);
  });

  test("reads Bun's counts and names the failing tests once", () => {
    const r = resultOf("c0", 1, "(fail) a > b [2ms]\n 12 pass\n 4 skip\n 1 fail\nsrc/a.ts(3,1): error TS2322: no\n(fail) a > b [2ms]\n", 5);
    expect([r.pass, r.skip, r.fail]).toEqual([12, 4, 1]);
    expect(r.failed).toEqual(["(fail) a > b [2ms]", "src/a.ts(3,1): error TS2322: no"]);
  });
});
