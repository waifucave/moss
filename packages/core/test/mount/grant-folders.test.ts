// Which folders a command's write grants name (src/mount/grant-folders.ts, lane XC's engine slice 3; the
// coordinator's rule): each named path's containing folder (the path itself when it is a folder there), de-duplicated
// by ancestry, at most 4 per computer, past that their common ancestor unless it is the computer's home root.
import { describe, expect, test } from "bun:test";
import { grantFolders, namedPaths } from "../../src/mount/grant-folders";
import { EngineGrants, refusedNote } from "../../src/mount/grants";

const o = { computers: ["Alpha", "Studio", "Laptop"], scratch: "/m/scratch/luna", os: "linux" as const };
const folders = new Set(["home/Studio/proj", "home/Studio/proj/src", "home/Studio/a", "home/Studio/b"]);
const isFolder = async (p: string) => folders.has(p);

describe("the paths a command names", () => {
  test("relative and absolute forms, quoted or not, after an =; never behind a variable, ~, a glob or a ..", () => {
    const m = namedPaths(`cp notes.txt home/Studio/proj/notes.txt && sed -i s/a/b/ "home/Studio/proj/src/x.c" 'home/Laptop/d e/f' --out=home/Studio/b/o.txt /m/scratch/luna/home/Studio/a/y $HOME/home/Studio/z home/Studio/$D/w ~/home/Studio/q home/Studio/*.c home/Studio/../etc/passwd home/Nobody/x`, o);
    expect(m.get("Studio")).toEqual(["home/Studio/proj/notes.txt", "home/Studio/proj/src/x.c", "home/Studio/b/o.txt", "home/Studio/a/y"]);
    expect(m.get("Laptop")).toEqual(["home/Laptop/d e/f"]);
    expect(m.has("Nobody")).toBe(false);
  });

  test("a computer's name in another case: matched where the volume folds case, kept as the tree spells it", () => {
    expect(namedPaths("touch home/studio/proj/x", { ...o, os: "macos" }).get("Studio")).toEqual(["home/Studio/proj/x"]);
    expect(namedPaths("touch home/studio/proj/x", o).size).toBe(0);
  });
});

describe("the grant folders", () => {
  test("one path: its folder; a path that is a folder: itself", async () => {
    expect(await grantFolders("Studio", ["home/Studio/proj/notes.txt"], isFolder)).toEqual(["home/Studio/proj"]);
    expect(await grantFolders("Studio", ["home/Studio/proj"], isFolder)).toEqual(["home/Studio/proj"]);
  });

  test("two paths in one folder, or one inside another's folder: one grant, the outer folder", async () => {
    expect(await grantFolders("Studio", ["home/Studio/proj/a.txt", "home/Studio/proj/b.txt"], isFolder)).toEqual(["home/Studio/proj"]);
    expect(await grantFolders("Studio", ["home/Studio/proj/a.txt", "home/Studio/proj/src/x.c"], isFolder)).toEqual(["home/Studio/proj"]);
  });

  test("two distant folders: two grants", async () => {
    expect(await grantFolders("Studio", ["home/Studio/a/x", "home/Studio/proj/y"], isFolder)).toEqual(["home/Studio/a", "home/Studio/proj"]);
  });

  test("more than 4: the common ancestor, never the computer's home root", async () => {
    const five = ["a", "b", "c", "d", "e"].map((x) => `home/Studio/work/${x}/f.txt`);
    expect(await grantFolders("Studio", five, isFolder)).toEqual(["home/Studio/work"]);
    const spread = ["a", "b", "c", "d", "e"].map((x) => `home/Studio/${x}/f.txt`);
    expect(await grantFolders("Studio", spread, isFolder)).toEqual([]);
  });

  test("a file right in the home root, or the root itself: no grant", async () => {
    expect(await grantFolders("Studio", ["home/Studio/notes.txt"], isFolder)).toEqual([]);
    expect(await grantFolders("Studio", ["home/Studio"], isFolder)).toEqual([]);
  });

  test("a path behind a variable is never seen: no grant, and the note says how to name it", () => {
    expect(namedPaths(`cp x "$DEST/notes.txt"`, o).size).toBe(0);
    expect(refusedNote(1, [{ computer: "Studio", path: "home/Studio/proj/notes.txt", why: "no_grant" }])).toContain("name the folder on Studio in the command itself (home/Studio/<folder>/…, not behind a variable), or `cd home/Studio/…` to run it there");
  });
});

describe("a change's grant", () => {
  test("the narrowest live grant covering every path, with its session; none: no grant", () => {
    let now = 0;
    const g = new EngineGrants(() => now);
    g.settle("k1", [{ id: "mg_wide", session: "main", computer: "Studio", folder: "home/Studio/proj", expiresAt: 100 }]);
    g.settle("k2", [{ id: "mg_narrow", session: "side", computer: "Studio", folder: "home/Studio/proj/src", expiresAt: 100 }]);
    g.take("k1", "c1");
    g.take("k2", "c2");
    expect(g.forChange(["main", "side"], "Studio", ["home/Studio/proj/src/x.c"])!.id).toBe("mg_narrow");
    expect(g.forChange(["main", "side"], "Studio", ["home/Studio/proj/x.c"])!.id).toBe("mg_wide");
    expect(g.forChange(["main", "side"], "Studio", ["home/Studio/proj/src/x.c", "home/Studio/proj/y"])!.id).toBe("mg_wide");
    expect(g.forChange(["main", "side"], "Studio", ["home/Studio/projX/a"])).toBeUndefined();
    expect(g.forChange(["other"], "Studio", ["home/Studio/proj/x.c"])).toBeUndefined();
    now = 100;
    expect(g.forChange(["main", "side"], "Studio", ["home/Studio/proj/x.c"])).toBeUndefined();
  });

  test("taken only by exactly the call it was settled for; released at the command's end; dropped with the session", () => {
    const g = new EngineGrants(() => 0);
    const k = EngineGrants.key("s1", "toolu_1", "make");
    g.settle(k, [{ id: "mg_1", session: "s1", computer: "Studio", folder: "home/Studio/p", expiresAt: 9 }]);
    expect(g.take(EngineGrants.key("s1", "toolu_1", "make && rm -rf x"), "c")).toEqual([]);
    expect(g.take(k, "c").map((x) => x.id)).toEqual(["mg_1"]);
    expect(g.anyLive(["s1"], "Studio")).toBe(true);
    expect(g.release("c").map((x) => x.id)).toEqual(["mg_1"]);
    expect(g.anyLive(["s1"], "Studio")).toBe(false);
    g.settle(k, [{ id: "mg_2", session: "s1", computer: "Studio", folder: "home/Studio/p", expiresAt: 9 }]);
    expect(g.dropSession("s1").map((x) => x.id)).toEqual(["mg_2"]);
  });

  test("the note for a held name: the reason and the way through on that computer", () => {
    const n = refusedNote(2, [{ computer: "Studio", path: "home/Studio/proj/.git/config", why: "refused" }, { computer: "Studio", path: "home/Studio/proj/.git/HEAD", why: "refused" }]);
    expect(n).toContain("2 changes through the live folder were refused");
    expect(n).toContain("runs code later or holds secrets");
    expect(n).toContain("`cd home/Studio/proj && git init`");
  });
});
