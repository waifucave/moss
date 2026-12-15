import { describe, expect, test } from "bun:test";
import { entryData, listEntries } from "../../packages/core/src/browser/headless/unzip";
import { FONT, richDocx, richXlsx, titledPptx } from "./craft-fixtures";

const parts = (b: Uint8Array): Map<string, string> => new Map(listEntries(b).filter((e) => !e.isDir).map((e) => [e.name, new TextDecoder().decode(entryData(b, e, (d) => Bun.hash.crc32(d), e.size))]));

describe("the pictures' documents", () => {
  test("the .docx has a heading style, paragraphs, and names only the shipped font", () => {
    const p = parts(richDocx());
    expect(p.get("word/document.xml")).toContain("Quarterly report");
    expect(p.get("word/document.xml")).toContain('w:pStyle w:val="Heading1"');
    expect(p.get("word/styles.xml")).toContain(`w:ascii="${FONT}"`);
    expect(new Set([...(p.get("word/styles.xml") ?? "").matchAll(/w:ascii="([^"]+)"/g)].map((m) => m[1]))).toEqual(new Set([FONT]));
  });
  test("the .xlsx has a styles part, shared strings, typed cells and a formula with its result", () => {
    const p = parts(richXlsx());
    expect([...p.keys()]).toEqual(expect.arrayContaining(["xl/styles.xml", "xl/sharedStrings.xml", "xl/worksheets/sheet1.xml"]));
    const sheet = p.get("xl/worksheets/sheet1.xml")!;
    expect(sheet).toContain("<f>SUM(D2:D6)</f>");
    expect(sheet).toContain("<f>B2*C2</f><v>594</v>");
    expect(p.get("xl/_rels/workbook.xml.rels")).toContain("styles.xml");
  });
  test("the .pptx has a title in the shipped font", () => {
    const p = parts(titledPptx(new Uint8Array([137, 80, 78, 71])));
    const slide = p.get("ppt/slides/slide1.xml")!;
    expect(slide).toContain("Quarterly review");
    expect(slide).toContain(`typeface="${FONT}"`);
  });
});
