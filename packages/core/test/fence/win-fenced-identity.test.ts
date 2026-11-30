// win-fenced.ts's `identityChecked` (lane PW): around a Windows peer folder's root, rule 4 stamps exactly what its caller
// recorded by identity, and rule 7's path-based belts (git keys, hooks, missing fenced paths, new pattern matches) leave
// that root to the caller's after-walk (`checkedRootSplit`). The real stamps are the Windows e2e's.
import { describe, expect, test } from "bun:test";
import { checkedRootSplit, existingDeniesOf } from "../../src/fence/win-fenced";

const FOLDER = "C:\\Users\\me\\proj";
const TEMP = "C:\\Users\\me\\AppData\\Local\\Temp\\moss-peer-x\\peer-1";
const DENY = [`${FOLDER}\\**\\.[eE][nN][vV][rR][cC]`, `${FOLDER}\\**\\*.[gG][iI][tT]`, "C:\\Users\\me\\**\\.[hH][uU][sS][kK][yY]", "C:\\Users\\me\\.moss", `${TEMP}\\**\\.[vV][sS][cC][oO][dD][eE]`];

describe("checkedRootSplit", () => {
  test("without a checked root: everything as before", () => {
    const s = checkedRootSplit(DENY, [TEMP, FOLDER]);
    expect(s.walk).toEqual(DENY);
    expect(s.beltRoots).toEqual([TEMP, FOLDER]);
    expect(s.stamped).toEqual([]);
    expect(s.keep(`${FOLDER}\\.envrc`)).toBe(true);
  });

  test("with one: the folder's own patterns aren't walked, nothing the walk finds in it is kept, the record is stamped, rule 7 skips it", () => {
    const stamped = [`${FOLDER}\\.envrc`, `${FOLDER}\\repo\\.git`];
    const s = checkedRootSplit(DENY, [TEMP, FOLDER], { root: FOLDER, stamped });
    expect(s.walk).toEqual(["C:\\Users\\me\\**\\.[hH][uU][sS][kK][yY]", "C:\\Users\\me\\.moss", `${TEMP}\\**\\.[vV][sS][cC][oO][dD][eE]`]);
    // A pattern from above the folder still walks, but its matches inside the folder are the caller's (its record has them).
    expect(s.keep(`${FOLDER}\\x\\.husky`)).toBe(false);
    expect(s.keep("C:\\Users\\me\\other\\.husky")).toBe(true);
    expect(s.keep(`${TEMP}\\.vscode`)).toBe(true);
    expect(s.stamped).toEqual(stamped);
    expect(s.beltRoots).toEqual([TEMP]);
    // Another spelling of the same root is the same root.
    expect(checkedRootSplit(DENY, [TEMP, "c:/users/ME/proj"], { root: FOLDER, stamped }).beltRoots).toEqual([TEMP]);
  });

  test("what rule 4 then stamps in the folder, end to end over a listing: only the record", () => {
    const tree: Record<string, string[]> = { [FOLDER]: [".envrc", "repo", "x"], [`${FOLDER}\\repo`]: [".git"], [`${FOLDER}\\x`]: [".husky"], [`${FOLDER}\\repo\\.git`]: [] };
    const dirs = new Set([FOLDER, `${FOLDER}\\repo`, `${FOLDER}\\x`, `${FOLDER}\\repo\\.git`, `${FOLDER}\\x\\.husky`, "C:\\Users\\me"]);
    const o = { list: (d: string) => (d === "C:\\Users\\me" ? ["proj"] : tree[d] ?? []), isDir: (p: string) => dirs.has(p), exists: () => false };
    const s = checkedRootSplit(DENY.slice(0, 3), [FOLDER], { root: FOLDER, stamped: [`${FOLDER}\\.envrc`] });
    const walked = existingDeniesOf(s.walk, o).paths;
    expect(walked).toContain(`${FOLDER}\\x\\.husky`);
    expect([...walked.filter(s.keep), ...s.stamped]).toEqual([`${FOLDER}\\.envrc`]);
  });
});
