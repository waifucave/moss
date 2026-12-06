// win-close.ts (lane PW, the security reviewer's item 5): what is moved aside is closed to every other account, entry by
// entry, top-down, never through a link, bounded; the system calls are faked here (the probe proves them on a runner).
import { describe, expect, test } from "bun:test";
import { closedSddl, closeToOthers } from "../../src/fence/win-close";

const SID = "S-1-5-21-1-2-3-1001";
const tree: Record<string, { dir: boolean; link?: boolean; names?: string[] }> = {
  "C:\\q\\a": { dir: true, names: ["f.txt", "sub", "j"] },
  "C:\\q\\a\\f.txt": { dir: false },
  "C:\\q\\a\\sub": { dir: true, names: ["g.txt"] },
  "C:\\q\\a\\sub\\g.txt": { dir: false },
  "C:\\q\\a\\j": { dir: true, link: true, names: ["outside.txt"] },
};
const fakes = (seen: string[], fail?: string) => ({
  one: (p: string) => { seen.push(p); return p === fail ? "access denied" : undefined; },
  lstat: (p: string) => (tree[p] === undefined ? undefined : { isDirectory: () => tree[p]!.dir, isSymbolicLink: () => tree[p]!.link === true }),
  list: (d: string) => tree[d]?.names,
});

describe("closeToOthers", () => {
  test("every entry, top-down; a link is closed as itself and never entered", () => {
    const seen: string[] = [];
    expect(closeToOthers("C:\\q\\a", SID, fakes(seen))).toBeUndefined();
    expect(seen).toEqual(["C:\\q\\a", "C:\\q\\a\\f.txt", "C:\\q\\a\\sub", "C:\\q\\a\\j", "C:\\q\\a\\sub\\g.txt"]);
  });
  test("a failure, a bound and a SID that isn't a local account's are said", () => {
    expect(closeToOthers("C:\\q\\a", SID, fakes([], "C:\\q\\a\\sub"))).toBe("C:\\q\\a\\sub: access denied");
    expect(closeToOthers("C:\\q\\a", SID, { ...fakes([]), limit: 2 })).toContain("more than 2 entries");
    expect(closeToOthers("C:\\q\\a", "S-1-1-0", fakes([]))).toContain("isn't a local account's");
  });
  test("the access list: the person owns it; the person and SYSTEM alone, protected", () => {
    expect(closedSddl(SID)).toBe(`O:${SID}D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;${SID})`);
  });
});
