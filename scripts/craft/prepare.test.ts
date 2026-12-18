// The Craft build's inputs (vendor/craft): every patch matches its pinned SHA-256, nothing unpinned is applied, and the
// Cargo lever names each craft-libs crate once. Nothing here fetches or builds.
import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assetProblems, cargoPatchSection, craftFontsProblems, gitBlobSha, manifestRows, orderedPatches, pinProblems, readPins, ROOT, webFaces, type Pins } from "./prepare";
import { assetNotice, fontLicences, fontNotice } from "./stage-web";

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

describe("craft-fonts, the text faces upstream's releases build with", () => {
  const H = "a".repeat(64);
  const manifest = [
    "# family | style | file | scripts | licence | licence file | sha256 | source",
    `Inter | Regular | fonts/inter/Inter-Regular.ttf | Latn | OFL-1.1 | fonts/inter/OFL.txt | ${H} | https://example.invalid/inter`,
    `Inter | SemiBold | fonts/inter/Inter-SemiBold.ttf | Latn | OFL-1.1 | fonts/inter/OFL.txt | ${H} | https://example.invalid/inter`,
    `Roboto | Regular | fonts/roboto/Roboto.ttf | Latn | OFL-1.1 | fonts/roboto/OFL.txt | ${H} | https://example.invalid/roboto`,
    `Noto Sans CJK SC | Regular | fonts/noto-sans-cjk-sc/NotoSansCJKsc-Regular.otf | Hans,Hant | OFL-1.1 | fonts/noto-sans-cjk-sc/OFL.txt | ${H} | x`,
    `Noto Sans Georgian | Regular | fonts/noto-sans-georgian/NotoSansGeorgian.ttf | Geor | OFL-1.1 | fonts/noto-sans-georgian/OFL.txt | ${H} | x`,
  ].join("\n");

  test("Design is built with craft-fonts at upstream's pinned commit, both manifests pinned", () => {
    const pins = readPins();
    expect(pins.editors.figcraft?.craftFonts).toBe(true);
    expect(pins.craftFonts?.repo).toBe("storytold/craft-fonts");
    expect(pins.craftFonts?.commit).toBe("37827adc41fd165f9a9234ac40f94dbad353aa69");
    expect(Object.keys(pins.craftFonts?.manifests ?? {}).sort()).toEqual(["fonts/latin-manifest.txt", "fonts/manifest.txt"]);
    expect(craftFontsProblems(pins.craftFonts, pins.editors)).toEqual([]);
  });

  test("an editor that builds with craft-fonts and no pin for it is a problem; a bad pin is named", () => {
    const editors = { figcraft: { craftFonts: true } } as unknown as Pins["editors"];
    expect(craftFontsProblems(undefined, editors)).toEqual(["craftFonts is not pinned, but figcraft build with it"]);
    expect(craftFontsProblems({ repo: "x", commit: "abc", manifests: { "../m.txt": "no" } }, editors)).toEqual([
      "craftFonts.repo is not owner/name", "craftFonts.commit is not a full commit sha", "craftFonts.manifests: ../m.txt is not a manifest in fonts/", "craftFonts.manifests: ../m.txt's pin is not a SHA-256",
    ]);
  });

  test("a manifest's faces, with their licence file and SHA-256; a line without a SHA-256 or leaving the checkout is refused", () => {
    const rows = manifestRows(manifest);
    expect(rows.map((r) => `${r.family} ${r.style}`)).toEqual(["Inter Regular", "Inter SemiBold", "Roboto Regular", "Noto Sans CJK SC Regular", "Noto Sans Georgian Regular"]);
    expect(rows[0]).toMatchObject({ file: "fonts/inter/Inter-Regular.ttf", licence: "OFL-1.1", licenceFile: "fonts/inter/OFL.txt", sha256: H });
    expect(() => manifestRows("Inter | Regular | fonts/inter/Inter-Regular.ttf | Latn | OFL-1.1 | fonts/inter/OFL.txt | nohash | x")).toThrow("without a SHA-256");
    expect(() => manifestRows(`Inter | Regular | ../Inter.ttf | Latn | OFL-1.1 | fonts/inter/OFL.txt | ${H} | x`)).toThrow("outside the checkout");
  });

  test("a web build embeds Inter, Georgian and Arabic only (no Roboto, no CJK), and ships their OFL texts with a notice", () => {
    const web = webFaces(manifestRows(manifest));
    expect(web.map((r) => `${r.family} ${r.style}`)).toEqual(["Inter Regular", "Inter SemiBold", "Noto Sans Georgian Regular"]);
    const licences = fontLicences(web);
    expect(licences).toEqual({ "OFL-inter.txt": "fonts/inter/OFL.txt", "OFL-noto-sans-georgian.txt": "fonts/noto-sans-georgian/OFL.txt" });
    expect(fontNotice({ repo: "storytold/craft-fonts", commit: "c".repeat(40), manifests: {} }, web, licences)).toBe(
      `The text faces Inter Regular, Inter SemiBold, Noto Sans Georgian Regular are embedded from github.com/storytold/craft-fonts (${"c".repeat(40)}) under the SIL Open Font License 1.1 (OFL-inter.txt, OFL-noto-sans-georgian.txt).\n`,
    );
  });
});
