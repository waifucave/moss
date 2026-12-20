// Which folders a command's write grants name (src/mount/grant-folders.ts, lane XC's engine slice 3; the
// coordinator's rule): each named path's containing folder (the path itself when it is a folder there), de-duplicated
// by ancestry, at most 4 per computer, past that their common ancestor unless it is the computer's home root.
import { describe, expect, test } from "bun:test";
import { grantFolders, leadingCdBase, namedPaths } from "../../src/mount/grant-folders";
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

  test("a leading literal `cd` moves the base later relative paths resolve against", async () => {
    // `cd home/Studio/proj && touch a b`: against the working folder, never `cd`'s word or the command's.
    const m = namedPaths("cd home/Studio/proj && touch a b", o);
    expect(m.get("Studio")).toEqual(["home/Studio/proj/", "home/Studio/proj/touch", "home/Studio/proj/a", "home/Studio/proj/b"]);
    expect(await grantFolders("Studio", m.get("Studio")!, isFolder)).toEqual(["home/Studio/proj"]);
    // `cd home/Studio/proj && ./build.sh`: the working folder itself, whether or not the holder says it is a folder.
    const build = namedPaths("cd home/Studio/proj && ./build.sh", o);
    expect(build.get("Studio")).toEqual(["home/Studio/proj/", "home/Studio/proj/build.sh"]);
    expect(await grantFolders("Studio", build.get("Studio")!, async () => false)).toEqual(["home/Studio/proj"]);
    // `cd` to a computer's whole home: never a grant of the root.
    expect(await grantFolders("Studio", namedPaths("cd home/Studio && ./x", o).get("Studio")!, isFolder)).toEqual([]);
    // Chained: each `cd` from where the last one left it.
    const chained = namedPaths("cd home/Studio && cd proj && rm -f c", o);
    expect(await grantFolders("Studio", chained.get("Studio")!, isFolder)).toEqual(["home/Studio/proj"]);
    // `cd a && cd b && rm c`: the base is scratch/a/b, not a live folder: nothing named there.
    expect(namedPaths("cd a && cd b && rm c home/Studio/x", o).size).toBe(0);
    // `;`, a newline, `pushd`, the absolute live folder: followed too; a later absolute path is read as written.
    expect(namedPaths("cd /m/scratch/luna/home/Laptop/docs; touch n", o).get("Laptop")).toEqual(["home/Laptop/docs/", "home/Laptop/docs/touch", "home/Laptop/docs/n"]);
    expect(namedPaths("pushd home/Studio/a\ntouch y /m/scratch/luna/home/Studio/b/z", o).get("Studio")).toEqual(["home/Studio/a/", "home/Studio/a/touch", "home/Studio/a/y", "home/Studio/b/z"]);
    // `cd` to a folder outside the live folder: a relative `home/…` then stands for a path under that folder.
    expect(namedPaths("cd /tmp && touch home/Studio/x", o).size).toBe(0);
  });

  test("a leading `cd` is read as the router reads it: a new line or CRLF ends it, a quoted folder may hold a space, `cd X &&` alone moves the base", () => {
    const touch = (c: string) => namedPaths(c, o).get("Studio");
    expect(touch("cd home/Studio/a\ntouch y")).toEqual(["home/Studio/a/", "home/Studio/a/touch", "home/Studio/a/y"]);
    expect(touch("cd home/Studio/a\r\ntouch y")).toEqual(["home/Studio/a/", "home/Studio/a/touch", "home/Studio/a/y"]);
    expect(touch("pushd home/Studio/a\r\ntouch y")).toEqual(["home/Studio/a/", "home/Studio/a/touch", "home/Studio/a/y"]);
    expect(touch(`cd 'home/Studio/my proj' && touch y`)).toEqual(["home/Studio/my proj/", "home/Studio/my proj/touch", "home/Studio/my proj/y"]);
    expect(touch(`cd "home/Studio/my proj"; touch y`)).toEqual(["home/Studio/my proj/", "home/Studio/my proj/touch", "home/Studio/my proj/y"]);
    // A folder given alone, or with nothing after `&&`: the base moves and nothing else is named.
    expect(leadingCdBase("cd home/Studio/a", "/m/scratch/luna")).toEqual({ base: "/m/scratch/luna/home/Studio/a", rest: "" });
    expect(leadingCdBase("cd home/Studio/a &&", "/m/scratch/luna")).toEqual({ base: "/m/scratch/luna/home/Studio/a", rest: "" });
    expect(leadingCdBase("cd home/Studio/a\r\n", "/m/scratch/luna")).toEqual({ base: "/m/scratch/luna/home/Studio/a", rest: "" });
    // An empty quoted folder, a quote or a shell character in a bare one: not followed.
    for (const c of [`cd "" && touch home/Studio/x`, `cd '' && touch home/Studio/x`, "cd a(b) && touch home/Studio/x", "cd a<b && touch home/Studio/x"]) expect([c, namedPaths(c, o).size]).toEqual([c, 0]);
  });

  test("a `cd` it can't follow: no grant for anything in the command", () => {
    for (const c of [
      "(cd home/Studio/x; touch y)",
      'cd "$DIR" && touch home/Studio/proj/y',
      "cd ~/w && touch home/Studio/proj/y",
      "cd home/Studio/* && touch y",
      "cd home/Studio/proj/.. && touch y",
      "cd home/Studio/proj || exit 1; touch y",
      "test -d x && cd home/Studio/proj && touch y",
      "touch home/Studio/proj/y && cd home/Studio/a && touch z",
      "cd - && touch home/Studio/proj/y",
      "if true; then cd home/Studio/proj; fi; touch y",
    ]) expect(namedPaths(c, o).size).toBe(0);
  });

  test("an environment's name in another case: matched where the volume folds case, kept as the tree spells it", () => {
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

  test("more than 4: the common ancestor, never the environment's home root", async () => {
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

  test("the note for a held name: the reason and the way through on that environment", () => {
    const n = refusedNote(2, [{ computer: "Studio", path: "home/Studio/proj/.git/config", why: "refused" }, { computer: "Studio", path: "home/Studio/proj/.git/HEAD", why: "refused" }]);
    expect(n).toContain("2 changes through the live folder were refused");
    expect(n).toContain("runs code later or holds secrets");
    expect(n).toContain("`cd home/Studio/proj && git init`");
  });
});
