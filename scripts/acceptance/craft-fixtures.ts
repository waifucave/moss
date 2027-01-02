// The small documents the Craft pictures open (craft-pictures.ts): real enough that no editor shows an error or a missing-font question on
// open, and not empty. Generated here from text, as office-step.ts builds its minimal files; no binary comes from outside. The one font is Inter,
// which the editors ship with.
import { pptxWithPicture, storedZip } from "./office-step";

const NS = "http://schemas.openxmlformats.org";
const XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`;
const esc = (t: string): string => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export const FONT = "Inter";

/** A document with a heading and three paragraphs, a second heading and a short list, in Inter (the styles name the font, so nothing is "missing"). */
export function richDocx(): Uint8Array {
  const W = `${NS}/wordprocessingml/2006/main`;
  const run = (t: string, rpr = "") => `<w:r>${rpr === "" ? "" : `<w:rPr>${rpr}</w:rPr>`}<w:t xml:space="preserve">${esc(t)}</w:t></w:r>`;
  const para = (t: string, style?: string) => `<w:p>${style === undefined ? "" : `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>`}${run(t)}</w:p>`;
  const body = [
    para("Quarterly report", "Heading1"),
    para("Revenue grew in every region this quarter, led by the new subscription plans. Costs stayed flat while the team doubled its release cadence."),
    para("The next quarter focuses on reliability: fewer incidents, faster recovery and a calmer on-call rotation for everyone on the team."),
    para(LINE),
    para("Highlights", "Heading2"),
    para("Subscriptions up 18 percent on the quarter."),
    para("Median support reply time under two hours."),
    para("Three regions now served from local infrastructure."),
  ].join("");
  const font = `<w:rFonts w:ascii="${FONT}" w:hAnsi="${FONT}" w:eastAsia="${FONT}" w:cs="${FONT}"/>`;
  return storedZip({
    "[Content_Types].xml": `${XML}<Types xmlns="${NS}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`,
    "_rels/.rels": `${XML}<Relationships xmlns="${NS}/package/2006/relationships"><Relationship Id="rId1" Type="${NS}/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/_rels/document.xml.rels": `${XML}<Relationships xmlns="${NS}/package/2006/relationships"><Relationship Id="rId1" Type="${NS}/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    "word/styles.xml": `${XML}<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr>${font}<w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>`
      + `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>`
      + `<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr>${font}<w:b/><w:sz w:val="40"/><w:szCs w:val="40"/></w:rPr></w:style>`
      + `<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="200" w:after="80"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr>${font}<w:b/><w:sz w:val="30"/><w:szCs w:val="30"/></w:rPr></w:style></w:styles>`,
    "word/document.xml": `${XML}<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  });
}

/** A workbook with a styled header row, five typed rows (text, numbers, a date-like number), formulas with their results and a total, a styles part and shared strings. */
/** The words of richXlsx's style samples (rows 9 to 12 of column A: regular, bold, italic, bold italic). */
export const SAMPLE = "Weight sample";
/** Japanese and emoji in the pictures of Documents, Slides and Photo: a face that is missing shows as a box. */
export const LINE = "見積書　春の予定　カタカナ　😀🎉🚀";

export function richXlsx(): Uint8Array {
  const S = `${NS}/spreadsheetml/2006/main`;
  const items: [string, number, number][] = [["Hosting", 12, 49.5], ["Support seats", 8, 29], ["Storage (TB)", 4, 120], ["Design licences", 6, 15.75], ["Training days", 2, 600]];
  const strings = ["Item", "Quantity", "Unit price", "Total", ...items.map((i) => i[0]), "Grand total", SAMPLE];
  const sst = (t: string) => strings.indexOf(t);
  let rows = `<row r="1">${["A", "B", "C", "D"].map((c, i) => `<c r="${c}1" s="1" t="s"><v>${sst(strings[i]!)}</v></c>`).join("")}</row>`;
  let sum = 0;
  items.forEach(([name, q, p], i) => {
    const r = i + 2;
    sum += q * p;
    rows += `<row r="${r}"><c r="A${r}" t="s"><v>${sst(name)}</v></c><c r="B${r}"><v>${q}</v></c><c r="C${r}" s="2"><v>${p}</v></c><c r="D${r}" s="2"><f>B${r}*C${r}</f><v>${q * p}</v></c></row>`;
  });
  const last = items.length + 2;
  rows += `<row r="${last}"><c r="A${last}" s="1" t="s"><v>${sst("Grand total")}</v></c><c r="D${last}" s="3"><f>SUM(D2:D${last - 1})</f><v>${sum}</v></c></row>`;
  // The style samples, after an empty row: the same words regular, bold, italic and bold italic (the picture job compares their ink).
  const samples = [0, 4, 5, 6].map((style, i) => `<row r="${last + 2 + i}"><c r="A${last + 2 + i}" s="${style}" t="s"><v>${sst(SAMPLE)}</v></c></row>`).join("");
  rows += samples;
  const end = last + 5;
  return storedZip({
    "[Content_Types].xml": `${XML}<Types xmlns="${NS}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>`,
    "_rels/.rels": `${XML}<Relationships xmlns="${NS}/package/2006/relationships"><Relationship Id="rId1" Type="${NS}/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `${XML}<workbook xmlns="${S}" xmlns:r="${NS}/officeDocument/2006/relationships"><sheets><sheet name="Budget" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `${XML}<Relationships xmlns="${NS}/package/2006/relationships"><Relationship Id="rId1" Type="${NS}/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${NS}/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId3" Type="${NS}/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>`,
    "xl/styles.xml": `${XML}<styleSheet xmlns="${S}"><numFmts count="1"><numFmt numFmtId="164" formatCode="&quot;$&quot;#,##0.00"/></numFmts>`
      + `<fonts count="4"><font><sz val="11"/><name val="${FONT}"/></font><font><b/><sz val="11"/><name val="${FONT}"/></font><font><i/><sz val="11"/><name val="${FONT}"/></font><font><b/><i/><sz val="11"/><name val="${FONT}"/></font></fonts>`
      + `<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE8EEF7"/><bgColor indexed="64"/></patternFill></fill></fills>`
      + `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>`
      + `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>`
      + `<cellXfs count="7"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="1" fillId="2" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1"/>`
      + `<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>`
      + `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
    "xl/sharedStrings.xml": `${XML}<sst xmlns="${S}" count="${strings.length}" uniqueCount="${strings.length}">${strings.map((t) => `<si><t>${esc(t)}</t></si>`).join("")}</sst>`,
    "xl/worksheets/sheet1.xml": `${XML}<worksheet xmlns="${S}"><dimension ref="A1:D${end}"/><cols><col min="1" max="1" width="22" customWidth="1"/><col min="2" max="4" width="14" customWidth="1"/></cols><sheetData>${rows}</sheetData></worksheet>`,
  });
}

/** A one-slide deck: a title and a line under it in Inter, over the picture the generator puts on the slide. */
export function titledPptx(png: Uint8Array): Uint8Array {
  const text = (id: number, name: string, x: number, y: number, cx: number, cy: number, size: number, bold: boolean, t: string) =>
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr wrap="square"/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="${size}" b="${bold ? 1 : 0}"><a:latin typeface="${FONT}"/><a:cs typeface="${FONT}"/></a:rPr><a:t>${esc(t)}</a:t></a:r></a:p></p:txBody></p:sp>`;
  return pptxWithPicture(png, text(10, "Title", 457200, 228600, 8229600, 914400, 4400, true, "Quarterly review") + text(11, "Subtitle", 457200, 4114800, 8229600, 640080, 2000, false, "Growth, costs and the road ahead") + text(12, "Line", 457200, 4846320, 8229600, 640080, 2000, false, LINE));
}
