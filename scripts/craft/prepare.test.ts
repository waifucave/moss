// The Craft build's inputs (vendor/craft): every patch matches its pinned SHA-256, nothing unpinned is applied, and the
// Cargo lever names each craft-libs crate once. Nothing here fetches or builds.
import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assetProblems, cargoPatchSection, gitBlobSha, orderedPatches, pinProblems, readPins, ROOT, type Pins } from "./prepare";
import { assetNotice } from "./stage-web";

const tmp = mkdtempSync(join(tmpdir(), "craft-pins-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** A copy of vendor/craft to break. */
function copy(name: string): string {
  const root = join(tmp, name);
  mkdirSync(join(root, "vendor"), { recursive: true });
  cpSync(join(ROOT, "vendor", "craft"), join(root, "vendor", "craft"), { recursive: true });
  return root;
}

describe("the pins", () => {
  test("every patch in the repo matches its pinned SHA-256, and every pinned patch is there", () => {
    expect(pinProblems(readPins())).toEqual([]);
  });

  test("the editor's craft-libs rev is the patched one, and the second rev is another", () => {
    const pins = readPins();
    expect(pins.editors.gridcraft?.libsRev).toBe(pins.libs.rev);
    expect(pins.twoRevs.rev).not.toBe(pins.libs.rev);
    expect(pins.editors.gridcraft?.commit).toMatch(/^[0-9a-f]{40}$/);
  });

  test("Design uses its own pinned library revision and rejects a swap to the Sheets revision", () => {
    const pins = readPins();
    const design = pins.editors.figcraft!;
    expect(design.libsRev).toBe("d45308b704a4c60e3538c38294b911ba6fa514f0");
    expect(design.eguiRev).toBe("6121fec2a54fbbb50246b27a59cfcb818e6921f9");
    expect(pinProblems({ ...pins, editors: { ...pins.editors, figcraft: { ...design, libsRev: pins.libs.rev } } }).some((p) => p.startsWith("editors.figcraft.libsRev"))).toBe(true);
  });

  test("a patch changed by one byte is refused, naming it", () => {
    const root = copy("changed");
    const pins = readPins(root);
    const name = orderedPatches(pins.libs)[0]!;
    writeFileSync(join(root, "vendor", "craft", "libs", "patches", name), "diff --git a/x b/x\n");
    const problems = pinProblems(pins, root);
    expect(problems.length).toBe(1);
    expect(problems[0]).toContain(`libs/patches/${name}: SHA-256`);
  });

  test("a patch on disk that pins.json doesn't name is refused, and so is a pinned one that is missing", () => {
    const root = copy("extra");
    writeFileSync(join(root, "vendor", "craft", "gridcraft", "patches", "0099-unpinned.patch"), "x");
    const pins = readPins(root);
    const problems = pinProblems({ ...pins, libs: { ...pins.libs, patches: { ...pins.libs.patches, "0098-gone.patch": "0".repeat(64) } } }, root);
    expect(problems).toContain("gridcraft/patches/0099-unpinned.patch is not in pins.json");
    expect(problems).toContain("libs/patches/0098-gone.patch is pinned but missing");
  });

  test("a short sha, a second rev equal to the first, and an editor on another craft-libs rev are each named", () => {
    const pins = readPins();
    const broken: Pins = { ...pins, libs: { ...pins.libs, rev: "8fa4db6" }, twoRevs: { ...pins.twoRevs, rev: "8fa4db6" } };
    const problems = pinProblems(broken);
    expect(problems).toContain("libs.rev is not a full commit sha");
    expect(problems.some((p) => p.startsWith("twoRevs.rev is the pinned craft-libs rev"))).toBe(true);
    expect(problems.some((p) => p.startsWith("editors.gridcraft.libsRev"))).toBe(true);
  });
});

describe("an editor's assets (files a patch needs from another repository)", () => {
  test("Sheets' web cell faces are pinned: four Carlito faces and their licence, from one commit of google/fonts, by git blob hash", () => {
    const a = readPins().editors.gridcraft?.assets;
    expect(a?.repo).toBe("google/fonts");
    expect(Object.keys(a?.files ?? {}).map((f) => f.slice(f.lastIndexOf("/") + 1)).sort()).toEqual(["Carlito-Bold.ttf", "Carlito-BoldItalic.ttf", "Carlito-Italic.ttf", "Carlito-Regular.ttf", "OFL.txt"]);
    expect(assetProblems("gridcraft", a!)).toEqual([]);
    expect(assetNotice(a)).toContain("SIL Open Font License 1.1 (OFL-Carlito.txt)");
  });

  test("a file is checked by its git blob hash, as git names it", () => {
    expect(gitBlobSha(new TextEncoder().encode("hello\n"))).toBe("ce013625030ba8dba906f756967f9e9ca394464a");
  });

  test("a path out of the checkout, a short hash and a notice that isn't an asset are each named", () => {
    const problems = assetProblems("x", { repo: "a/b", commit: "99c71a0", files: { "../up.ttf": { from: "f.ttf", blob: "427b959" } }, notices: { "L.txt": "missing.txt" } });
    expect(problems).toContain("editors.x.assets.commit is not a full commit sha");
    expect(problems).toContain("editors.x.assets: ../up.ttf is not a plain path inside the checkout");
    expect(problems).toContain("editors.x.assets: ../up.ttf's blob is not a git blob hash");
    expect(problems).toContain("editors.x.assets.notices: L.txt is not one of the asset files");
  });
});

describe("the Cargo lever", () => {
  test("one path per crate, sorted, with forward slashes on every system", () => {
    const text = cargoPatchSection([{ name: "craft-web-host", dir: "C:\\w\\libs\\crates\\web-host" }, { name: "craft-theme", dir: "/w/libs/crates/theme" }]);
    expect(text).toBe('[patch."https://github.com/storytold/craft-libs"]\ncraft-theme = { path = "/w/libs/crates/theme" }\ncraft-web-host = { path = "C:/w/libs/crates/web-host" }\n');
  });
});
