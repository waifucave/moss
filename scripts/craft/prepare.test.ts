// The Craft build's inputs (vendor/craft): every patch matches its pinned SHA-256, nothing unpinned is applied, and the
// Cargo lever names each craft-libs crate once. Nothing here fetches or builds.
import { quietEditors } from "./quiet";
import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assetProblems, cargoPatchSection, craftFontsFor, craftFontsProblems, embeddedFaces, gitBlobSha, libsPatchesFor, manifestRows, orderedPatches, pinProblems, readPins, ROOT, rustRowsWithoutNames, webFaces, withoutNames, type Pins } from "./prepare";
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

  test("Documents, Slides, Film and Effects are pinned at their tags, with the inputs their own releases read", () => {
    const pins = readPins();
    const want: Record<string, [string, string, string]> = {
      wordcraft: ["v0.21.0", "21804e1e7e523b7d17d6ad6b80d401eee3e14320", "0005-vector-control-names.patch"],
      deckcraft: ["v0.20.0", "8fa4db64a9bb943520259ea95331a303ba788f21", "0004-moss-control-names.patch"],
      filmcraft: ["v0.21.1", "a4db799563c9ccd7217e1731ec34c58f6ba57248", "0004-moss-control-names.patch"],
      effectcraft: ["v0.26.0", "8fa4db64a9bb943520259ea95331a303ba788f21", "0004-moss-control-names.patch"],
    };
    for (const [id, [tag, libsRev, names]] of Object.entries(want)) {
      const e = pins.editors[id]!;
      expect([e.tag, e.libsRev, e.libsLocked], id).toEqual([tag, libsRev, true]);
      expect(libsPatchesFor(pins, id), id).toEqual(["0002-theme-name.patch", names, "0006-moss-disclosures.patch", ...(id === "wordcraft" ? ["0007-latex-source-link.patch", "0008-comment-card.patch", "0021-program-names-out.patch"] : [])]);
      expect(orderedPatches(e), id).toEqual(["0001-names-out.patch", "0002-moss-icons.patch", "0003-moss-symbols.patch", ...(quietEditors.includes(id) ? ["0004-quiet.patch"] : []), ...({ wordcraft: ["0005-comment-authors.patch", "0006-japanese-document-face.patch", "0007-japanese-page-count.patch"], deckcraft: ["0005-japanese-panel.patch", "0006-japanese-slide-prompts.patch", "0007-web-emoji.patch"], filmcraft: ["0005-wrap-panel-status.patch", "0006-japanese-panel.patch", "0007-japanese-history-status.patch", "0008-status-beside-cards.patch"], effectcraft: ["0005-japanese-text-face.patch", "0006-japanese-weight.patch"] }[id] ?? []), ...(e.program === true ? ["0010-program-names-out.patch"] : []), ...(e.program === true ? ["0011-program-emoji-face.patch"] : []), ...(id === "deckcraft" ? ["0012-unseen-emoji.patch"] : id === "wordcraft" ? ["0012-options-font-row.patch"] : [])]);
    }
    // Their releases read an older craft-fonts than the shared pin; Slides and Effects read none.
    for (const id of ["wordcraft", "filmcraft"]) expect(craftFontsFor(pins, id)?.commit).toBe("b076417b5880bd4154bd22f00695b1d28c6bea83");
    // Slides is MOSS's own choice: the shared commit, with the manifest its native check asks for too.
    expect(craftFontsFor(pins, "deckcraft")).toEqual({ ...pins.craftFonts!, manifests: { ...pins.craftFonts!.manifests, "fonts/simplified-chinese-manifest.txt": "5e42723fe7148934bff0ddf28191e59cc41b021cf82c21803a5477031a24b7c1" } });
    expect(craftFontsFor(pins, "effectcraft")).toBeUndefined();
    expect(craftFontsFor(pins, "figcraft")).toBe(pins.craftFonts!);
    expect(pins.editors.wordcraft?.i18n).toEqual({ repo: "storytold/craft-i18n", commit: "02f5956811881daad9ea25c87501671b1e140a97" });
    expect(pinProblems({ ...pins, editors: { ...pins.editors, wordcraft: { ...pins.editors.wordcraft!, i18n: { repo: "x", commit: "y" } } } })).toContain("editors.wordcraft.i18n is not a repository at a full commit sha");
  });

  test("a translation row goes with the text that named the makers' marks", () => {
    expect(withoutNames("# FilmCraft, ArtCraft\n\tArtCraft Website\tSite\n\tOpen\tOuvrir\n\tJoin us on Discord\tX\n")).toBe("\tOpen\tOuvrir\n");
    const rust = 'const SWEDISH: &[(&str, &str)] = &[\n    ("Open", "Öppna"),\n    ("Discord", "Discord"),\n    (\n        "Part of the ArtCraft family.",\n        "Del av ArtCraft.",\n    ),\n    (\n        "A \\"long\\" text",\n        "En lång text",\n    ),\n];\n';
    expect(rustRowsWithoutNames(rust)).toBe('const SWEDISH: &[(&str, &str)] = &[\n    ("Open", "Öppna"),\n    (\n        "A \\"long\\" text",\n        "En lång text",\n    ),\n];\n');
  });

  test("batch 2's editors are pinned at their tags and revs, each with craft-fonts, and opt in to the shared patches it uses", () => {
    const pins = readPins();
    const want: Record<string, [string, string, string, string[] | undefined]> = {
      vectorcraft: ["v0.25.3", "c390b247d77ec5ee50ac5e2bde6acb41c7fa8b9d", "22334cf00f062aa4a34d8a4a26257e4397f46cb7", ["0002-theme-name.patch", "0005-vector-control-names.patch", "0006-moss-disclosures.patch", "0009-toast-room.patch"]],
      pdfcraft: ["v0.23.2", "1955e5635f37405e001a086eb00f06762d3296a7", "9888a585552d872ec94734daf064f96a0a25c41e", [...pins.libs.apply!, "0009-toast-room.patch", "0010-page-grid.patch", "0011-progress-card.patch", "0012-signature-paper.patch", "0013-quiet-menu-row.patch"]],
      lightcraft: ["v0.22.0", "84fad67b66816941bd8b35adf86f60ec5155413c", "b2d2a1e948c43d95aa769d4f0a06fe6b869edc39", ["0004-lightcraft-names.patch"]],
    };
    for (const [id, [tag, commit, libsRev, libsPatches]] of Object.entries(want)) {
      const e = pins.editors[id]!;
      expect([e.tag, e.commit, e.libsRev, e.craftFonts], id).toEqual([tag, commit, libsRev, true]);
      expect(e.libsPatches, id).toEqual(libsPatches);
      expect(pins.libs.revisions?.[id], id).toBe(libsRev);
    }
    // Vector has a distinct registry entry point and uses its own page API.
    // Photo library draws its own enum, so only its names patch belongs in craft-libs.
    expect(libsPatchesFor(pins, "vectorcraft")).toEqual(["0002-theme-name.patch", "0005-vector-control-names.patch", "0006-moss-disclosures.patch", "0009-toast-room.patch"]);
    expect(libsPatchesFor(pins, "lightcraft")).toEqual(["0004-lightcraft-names.patch"]);
    expect(orderedPatches(pins.editors.lightcraft!)).toContain("0014-moss-icons.patch");
    for (const id of ["figcraft", "gridcraft", "vectorcraft", "pdfcraft"]) expect(libsPatchesFor(pins, id)).toContain("0006-moss-disclosures.patch");
    for (const id of ["figcraft", "gridcraft"]) expect(libsPatchesFor(pins, id)).toContain("0004-moss-control-names.patch");
    expect(libsPatchesFor(pins, "pdfcraft")).toEqual(["0001-web-host-theme-message.patch", "0002-theme-name.patch", "0003-embedded-chrome.patch", "0004-moss-control-names.patch", "0006-moss-disclosures.patch", "0009-toast-room.patch", "0010-page-grid.patch", "0011-progress-card.patch", "0012-signature-paper.patch", "0013-quiet-menu-row.patch"]);
    expect(libsPatchesFor(pins)).toEqual(["0001-web-host-theme-message.patch", "0002-theme-name.patch", "0003-embedded-chrome.patch", "0004-moss-control-names.patch", "0006-moss-disclosures.patch"]);
  });

  test("a shared patch named in the default set or an editor's own that isn't in the catalogue is refused, naming it", () => {
    const pins = readPins();
    const broken: Pins = { ...pins, libs: { ...pins.libs, apply: [...(pins.libs.apply ?? []), "0099-nope.patch"] }, editors: { ...pins.editors, lightcraft: { ...pins.editors.lightcraft!, libsPatches: ["0098-nope.patch"] } } };
    const problems = pinProblems(broken);
    expect(problems).toContain("libs.apply: 0099-nope.patch is not a shared patch in the catalogue");
    expect(problems).toContain("editors.lightcraft.libsPatches: 0098-nope.patch is not a shared patch in the catalogue");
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
  test("Sheets' web faces are pinned by git blob hash: four Carlito faces and Noto Sans JP for its cells from google/fonts, and Inter for its interface from craft-fonts, each with its licence", () => {
    const a = readPins().editors.gridcraft?.assets;
    expect(a?.repo).toBe("google/fonts");
    expect(Object.keys(a?.files ?? {}).map((f) => f.slice(f.lastIndexOf("/") + 1)).sort()).toEqual(["Carlito-Bold.ttf", "Carlito-BoldItalic.ttf", "Carlito-Italic.ttf", "Carlito-Regular.ttf", "Inter-Regular.ttf", "Inter-SemiBold.ttf", "NotoSansJP.ttf", "OFL-Inter.txt", "OFL-NotoSansJP.txt", "OFL.txt"]);
    expect(a?.files["crates/ui-egui/moss-fonts/Inter-Regular.ttf"]?.repo).toBe("storytold/craft-fonts");
    expect(assetProblems("gridcraft", a!)).toEqual([]);
    expect(assetNotice(a)).toContain("Inter-Regular.ttf, Inter-SemiBold.ttf from github.com/storytold/craft-fonts (");
    expect(assetNotice(a)).toContain("SIL Open Font License 1.1 (OFL-Carlito.txt, OFL-inter.txt, OFL-NotoSansJP.txt)");
  });

  test("a file is checked by its git blob hash, as git names it", () => {
    expect(gitBlobSha(new TextEncoder().encode("hello\n"))).toBe("ce013625030ba8dba906f756967f9e9ca394464a");
  });

  test("a path out of the checkout, a short hash and a notice that isn't an asset are each named", () => {
    const problems = assetProblems("x", { repo: "a/b", commit: "99c71a0", files: { "../up.ttf": { from: "f.ttf", blob: "427b959", repo: "c/d" } }, notices: { "L.txt": "missing.txt" } });
    expect(problems).toContain("editors.x.assets.commit is not a full commit sha");
    expect(problems).toContain("editors.x.assets: ../up.ttf is not a plain path inside the checkout");
    expect(problems).toContain("editors.x.assets: ../up.ttf's blob is not a git blob hash");
    expect(problems).toContain("editors.x.assets: ../up.ttf names a repository or a commit without the other");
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
    `BIZ UDPGothic | Regular | fonts/biz/BIZUDP-Gothic.ttf | Jpan | OFL-1.1 | fonts/biz/OFL.txt | ${H} | x`,
    `Noto Sans Arabic | Regular | fonts/noto-sans-arabic/NotoSansArabic.ttf | Arab | OFL-1.1 | fonts/noto-sans-arabic/OFL.txt | ${H} | x`,
    `Noto Sans Thai | Regular | fonts/noto-sans-thai/NotoSansThai.ttf | Thai | OFL-1.1 | fonts/noto-sans-thai/OFL.txt | ${H} | x`,
    `Noto Sans Hebrew | Bold | fonts/noto-sans-hebrew/NotoSansHebrew-Bold.ttf | Hebr | OFL-1.1 | fonts/noto-sans-hebrew/OFL.txt | ${H} | x`,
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
    expect(rows.map((r) => `${r.family} ${r.style}`)).toEqual(["Inter Regular", "Inter SemiBold", "Roboto Regular", "Noto Sans CJK SC Regular", "Noto Sans Georgian Regular", "BIZ UDPGothic Regular", "Noto Sans Arabic Regular", "Noto Sans Thai Regular", "Noto Sans Hebrew Bold"]);
    expect(rows[0]).toMatchObject({ file: "fonts/inter/Inter-Regular.ttf", licence: "OFL-1.1", licenceFile: "fonts/inter/OFL.txt", sha256: H });
    expect(() => manifestRows("Inter | Regular | fonts/inter/Inter-Regular.ttf | Latn | OFL-1.1 | fonts/inter/OFL.txt | nohash | x")).toThrow("without a SHA-256");
    expect(() => manifestRows(`Inter | Regular | ../Inter.ttf | Latn | OFL-1.1 | fonts/inter/OFL.txt | ${H} | x`)).toThrow("outside the checkout");
  });

  test("a web build embeds Inter, Georgian, Arabic and the one Japanese face only (no Roboto, no other CJK), and ships their OFL texts with a notice", () => {
    const web = webFaces(manifestRows(manifest));
    expect(web.map((r) => `${r.family} ${r.style}`)).toEqual(["Inter Regular", "Inter SemiBold", "Noto Sans Georgian Regular", "BIZ UDPGothic Regular", "Noto Sans Arabic Regular"]);
    const licences = fontLicences(web);
    expect(licences).toEqual({ "OFL-inter.txt": "fonts/inter/OFL.txt", "OFL-noto-sans-georgian.txt": "fonts/noto-sans-georgian/OFL.txt", "OFL-biz.txt": "fonts/biz/OFL.txt", "OFL-noto-sans-arabic.txt": "fonts/noto-sans-arabic/OFL.txt" });
    expect(fontNotice({ repo: "storytold/craft-fonts", commit: "c".repeat(40), manifests: {} }, web, licences)).toBe(
      `The text faces Inter Regular, Inter SemiBold, Noto Sans Georgian Regular, BIZ UDPGothic Regular, Noto Sans Arabic Regular are embedded from github.com/storytold/craft-fonts (${"c".repeat(40)}) under the SIL Open Font License 1.1 (OFL-inter.txt, OFL-noto-sans-georgian.txt, OFL-biz.txt, OFL-noto-sans-arabic.txt).\n`,
    );
  });

  test("each batch-2 editor embeds its own font crate's faces on the web", () => {
    const rows = manifestRows(manifest);
    const names = (id: string) => embeddedFaces(id, rows).map((r) => `${r.family} ${r.style}`);
    expect(names("figcraft")).toEqual(["Inter Regular", "Inter SemiBold", "Noto Sans Georgian Regular", "BIZ UDPGothic Regular", "Noto Sans Arabic Regular"]);
    expect(names("vectorcraft")).toEqual(["BIZ UDPGothic Regular"]);
    expect(names("pdfcraft")).toEqual(["BIZ UDPGothic Regular", "Noto Sans Arabic Regular", "Noto Sans Thai Regular", "Noto Sans Hebrew Bold"]);
    expect(names("lightcraft")).toEqual(["Noto Sans Georgian Regular", "BIZ UDPGothic Regular", "Noto Sans Thai Regular"]);
    expect(names("wordcraft")).toEqual(["Noto Sans Georgian Regular", "Noto Sans Arabic Regular"]);
    expect(names("filmcraft")).toEqual(["BIZ UDPGothic Regular", "Noto Sans Thai Regular"]);
  });
});
