// The office rows' own helpers: the workbook and the document the run writes are real zips (read back with the repo's
// own zip reader), the facts read off a saved file count a value only in the parts it is written in, and off a GitHub
// runner the rows skip.
import { describe, expect, test } from "bun:test";
import { listEntries } from "../../packages/core/src/browser/headless/unzip";
import { CELL_PARTS, DOC_PARTS, minimalDocx, minimalXlsx, OFFICE_STEPS, onRunner, osName, storedZip, xlsxFacts, zipFacts } from "./office-step";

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
    expect(OFFICE_STEPS.length).toBe(5);
  });
});
