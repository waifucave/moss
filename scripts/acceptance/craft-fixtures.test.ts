import { describe, expect, test } from "bun:test";
import { entryData, listEntries } from "../../packages/core/src/browser/headless/unzip";
import { FONT, richDocx, richXlsx, SAMPLE, titledPptx } from "./craft-fixtures";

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
  test("the .xlsx has the style samples: the same words regular, bold, italic and bold italic in A9 to A12, each its own font", () => {
    const p = parts(richXlsx());
    const sheet = p.get("xl/worksheets/sheet1.xml")!;
    const strings = [...(p.get("xl/sharedStrings.xml") ?? "").matchAll(/<t>([^<]*)<\/t>/g)].map((m) => m[1]);
    const sample = strings.indexOf(SAMPLE);
    expect(sample).toBeGreaterThan(0);
    const styleOf = (cell: string) => new RegExp(`<c r="${cell}" s="(\\d+)" t="s"><v>${sample}</v>`).exec(sheet)?.[1];
    const xfs = [...(p.get("xl/styles.xml") ?? "").split("<cellXfs")[1]!.matchAll(/<xf [^>]*fontId="(\d+)"/g)].map((m) => Number(m[1]));
    const fonts = (p.get("xl/styles.xml") ?? "").split("<fonts")[1]!.split("</fonts>")[0]!.split("<font>").slice(1);
    const look = (cell: string) => { const f = fonts[xfs[Number(styleOf(cell))]!]!; return `${f.includes("<b/>") ? "b" : ""}${f.includes("<i/>") ? "i" : ""}`; };
    expect(["A9", "A10", "A11", "A12"].map(look)).toEqual(["", "b", "i", "bi"]);
    expect(sheet).toContain('<dimension ref="A1:D12"/>');
  });
  test("the .pptx has a title in the shipped font", () => {
    const p = parts(titledPptx(new Uint8Array([137, 80, 78, 71])));
    const slide = p.get("ppt/slides/slide1.xml")!;
    expect(slide).toContain("Quarterly review");
    expect(slide).toContain(`typeface="${FONT}"`);
  });
});
