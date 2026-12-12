// The office rows' own helpers: the workbook and the document the run writes are real zips (read back with the repo's
// own zip reader), the facts read off a saved file count a value only in the parts it is written in, and off a GitHub
// runner the rows skip.
import { describe, expect, test } from "bun:test";
import { entryData, listEntries } from "../../packages/core/src/browser/headless/unzip";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { addParts, bigDocx, docxWithModel, docxWithPictures, pptxWithEquation, strictXlsx, xlsxWithSlicer, lostMedia, mediaOf, pptxWithPicture, xlsxWithPicture, CELL_PARTS, DOC_PARTS, minimalDocx, noisePng, minimalXlsx, OFFICE_STEPS, onRunner, osName, pictureOf, storedZip, xlsxFacts, zipFacts } from "./office-step";

describe("the office rows' helpers", () => {
  test("the workbook the run writes is a zip the repo's reader lists, with xl/workbook.xml", () => {
    const x = minimalXlsx();
    expect(listEntries(x).map((e) => e.name)).toEqual(["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/worksheets/sheet1.xml"]);
    expect(xlsxFacts(x, "<v>1</v>")).toEqual({ zip: true, workbook: true, has: true, parts: 5 });
    expect(xlsxFacts(x, "OFFICE-ROW-42").has).toBe(false);
  });

  test("the document the run writes is a zip with word/document.xml, its text there", () => {
    const d = minimalDocx();
    expect(listEntries(d).map((e) => e.name)).toEqual(["[Content_Types].xml", "_rels/.rels", "word/document.xml"]);
    expect(zipFacts(d, "Quarterly report.", "word/document.xml", DOC_PARTS)).toEqual({ zip: true, main: true, has: true, parts: 3 });
  });

  test("the noise picture is a valid PNG whose data is its own size, and the big document keeps it in word/media/", () => {
    const png = noisePng(64, 32);
    expect(Array.from(png.subarray(1, 4))).toEqual([0x50, 0x4e, 0x47]);
    // The IDAT chunk follows the signature (8 bytes) and the IHDR chunk (25): its length, its type, then the zlib data.
    expect(new TextDecoder().decode(png.subarray(37, 41))).toBe("IDAT");
    const data = inflateSync(png.subarray(41, 41 + new DataView(png.buffer).getUint32(33, false)));
    expect(data.length).toBe(32 * 65);
    const d = bigDocx(300_000);
    const entries = listEntries(d);
    expect(entries.map((e) => e.name)).toEqual(["[Content_Types].xml", "_rels/.rels", "word/_rels/document.xml.rels", "word/document.xml", "word/media/noise.png", "word/media/small.png"]);
    expect(entries.find((e) => e.name === "word/media/noise.png")!.size).toBeGreaterThan(300_000);
    expect(zipFacts(d, "Big report.", "word/document.xml", DOC_PARTS)).toMatchObject({ zip: true, main: true, has: true, parts: 6 });
  });

  test("the picture fixtures are zips with their media part, and the media's hashes say what an editor kept", () => {
    const png = noisePng(8, 8, 2);
    const names = (b: Uint8Array) => listEntries(b).map((e) => e.name);
    expect(names(docxWithPictures([{ name: "p1.png", bytes: png }]))).toContain("word/media/p1.png");
    expect(names(xlsxWithPicture(png))).toEqual(expect.arrayContaining(["xl/drawings/drawing1.xml", "xl/media/image1.png"]));
    expect(names(pptxWithPicture(png))).toEqual(expect.arrayContaining(["ppt/slides/slide1.xml", "ppt/media/image1.png"]));
    const before = mediaOf(pptxWithPicture(png));
    expect([...before.keys()]).toEqual(["ppt/media/image1.png"]);
    expect(lostMedia(before, new Map([["ppt/media/renamed.png", [...before.values()][0]!]]))).toEqual([]);
    expect(lostMedia(before, new Map())).toEqual(["ppt/media/image1.png"]);
  });

  test("the guard rows' fixtures are packages carrying what each editor's own docs say it doesn't keep", () => {
    const png = noisePng(8, 8, 2);
    const model = new Uint8Array(64).fill(7);
    const names = (b: Uint8Array) => listEntries(b).map((e) => e.name);
    const strict = strictXlsx();
    expect(names(strict)).toEqual(["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/worksheets/sheet1.xml"]);
    expect(new TextDecoder().decode(entryData(strict, listEntries(strict).find((e) => e.name === "_rels/.rels")!, (d) => Bun.hash.crc32(d)))).toContain("http://purl.oclc.org/ooxml/officeDocument/relationships/officeDocument");
    const docx = docxWithModel(png, model);
    expect(names(docx)).toEqual(expect.arrayContaining(["word/media/p1.png", "word/media/model1.glb"]));
    const text = (b: Uint8Array, name: string) => new TextDecoder().decode(entryData(b, listEntries(b).find((e) => e.name === name)!, (d) => Bun.hash.crc32(d)));
    expect(text(docx, "word/_rels/document.xml.rels")).toContain(`Type="http://schemas.microsoft.com/office/2017/06/relationships/model3d" Target="../word/media/model1.glb"`);
    expect(text(docx, "[Content_Types].xml")).toContain(`<Override PartName="/word/media/model1.glb" ContentType="model/gltf.binary"/>`);
    const slicer = xlsxWithSlicer();
    expect(names(slicer)).toContain("xl/slicers/slicer1.xml");
    expect(text(slicer, "xl/worksheets/_rels/sheet1.xml.rels")).toContain(`Type="http://schemas.microsoft.com/office/2007/relationships/slicer" Target="../../xl/slicers/slicer1.xml"`);
    const deck = pptxWithEquation(png);
    expect(text(deck, "ppt/slides/slide1.xml")).toContain("<m:oMath>");
    expect(names(deck)).toContain("ppt/media/image1.png");
    expect(addParts(minimalDocx(), [{ path: "word/x.bin", data: "x", type: "t", ct: "c", from: "word/document.xml" }]).length).toBeGreaterThan(minimalDocx().length);
  });

  test("a file that isn't a zip, or a value outside the cell parts, says so", () => {
    expect(xlsxFacts(new TextEncoder().encode("%PDF-1.7"), "x")).toEqual({ zip: false, workbook: false, has: false, parts: 0 });
    expect(xlsxFacts(storedZip({ "a.xml": "<a>OFFICE-ROW-42</a>" }), "OFFICE-ROW-42")).toEqual({ zip: true, workbook: false, has: false, parts: 1 });
    // A cell's value counts only in the sheet or the shared strings.
    expect(xlsxFacts(storedZip({ "xl/workbook.xml": "<w/>", "xl/sharedStrings.xml": "<si><t>OFFICE-ROW-42</t></si>" }), "OFFICE-ROW-42")).toEqual({ zip: true, workbook: true, has: true, parts: 2 });
    expect(CELL_PARTS).toEqual(["xl/worksheets/sheet1.xml", "xl/sharedStrings.xml"]);
  });

  test("the rows run on GitHub's runners only, and name the OS", () => {
    expect(onRunner({ GITHUB_ACTIONS: "true" })).toBe(true);
    expect(onRunner({})).toBe(false);
    expect([osName("darwin"), osName("linux"), osName("win32")]).toEqual(["macos", "linux", "windows"]);
    expect(OFFICE_STEPS.length).toBe(12);
  });

  test("a tool's picture is found inline, or as the PNG file a coding session's bridge saved and named", () => {
    const root = mkdtempSync(join(tmpdir(), "office-step-test-"));
    try {
      const home = join(root, ".moss");
      mkdirSync(join(root, ".moss", "outputs", "s1"), { recursive: true });
      const png = new Uint8Array(32);
      png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      new DataView(png.buffer).setUint32(16, 618);
      new DataView(png.buffer).setUint32(20, 736);
      writeFileSync(join(root, ".moss", "outputs", "s1", "a.png"), png);
      expect(pictureOf({ home }, { text: "x", images: 1 })).toBe("inline images=1");
      expect(pictureOf({ home }, { text: "Saved an image to home/runner/.moss/outputs/s1/a.png", images: 0 })).toBe("file .moss/outputs/s1/a.png png 618x736 bytes=32");
      expect(pictureOf({ home }, { text: "Saved an image to home/runner/.moss/outputs/s1/b.png", images: 0 })).toBe("none: .moss/outputs/s1/b.png isn't in the home");
      expect(pictureOf({ home }, { text: "the panel isn't open", images: 0 })).toStartWith("none");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
