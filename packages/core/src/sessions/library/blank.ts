// Empty documents for Library > New. Only fixed templates are used. No uploaded bytes,
// external relationships, macros, user text or paths belong inside the file.
import { type LIBRARY_METHODS } from "@waifucave/moss-protocol";
import type { z } from "zod";

export type BlankKind = z.infer<typeof LIBRARY_METHODS.libraryCreate.params>["extension"];

/** A small, stored ZIP of fixed XML or JSON parts. No compression, directories or extra fields. */
function archive(parts: Record<string, string>, prefix = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'): Buffer {
  const local: Buffer[] = [], directory: Buffer[] = [];
  let at = 0;
  for (const [path, xml] of Object.entries(parts)) {
    const name = Buffer.from(path), data = Buffer.from(prefix + xml);
    const header = Buffer.alloc(30), central = Buffer.alloc(46);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(33, 12); // 1980-01-01
    header.writeUInt32LE(Bun.hash.crc32(data) >>> 0, 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(name.length, 26);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    header.copy(central, 6, 4, 30);
    central.writeUInt32LE(at, 42);
    at += header.length + name.length + data.length;
    local.push(header, name, data);
    directory.push(central, name);
  }
  const bytes = Buffer.concat(directory), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(directory.length / 2, 8);
  end.writeUInt16LE(directory.length / 2, 10);
  end.writeUInt32LE(bytes.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...local, bytes, end]);
}

const ns = "http://schemas.openxmlformats.org";
const rel = ns + "/officeDocument/2006/relationships";
const drawing = ns + "/drawingml/2006/main";
const mime = "application/vnd.openxmlformats-officedocument.";
function links(...pairs: [string, string][]): string {
  return '<Relationships xmlns="' + ns + '/package/2006/relationships">' +
    pairs.map(([type, file], i) => '<Relationship Id="rId' + (i + 1) + '" Type="' + rel + '/' + type + '" Target="' + file + '"/>').join("") +
    "</Relationships>";
}

function office(main: string, parts: Record<string, [string, string]>, relations: Record<string, string> = {}): Buffer {
  const overrides = Object.entries(parts).map(([file, [type]]) =>
    '<Override PartName="/' + file + '" ContentType="' + mime + type + '+xml"/>').join("");
  return archive({
    "[Content_Types].xml": '<Types xmlns="' + ns + '/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' + overrides + "</Types>",
    "_rels/.rels": links(["officeDocument", main]),
    ...Object.fromEntries(Object.entries(parts).map(([name, [, content]]) => [name, content])),
    ...relations,
  });
}

function slides(): Buffer {
  const attrs = ' xmlns:p="' + ns + '/presentationml/2006/main" xmlns:a="' + drawing + '" xmlns:r="' + rel + '"';
  const empty = '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>';
  const colors = Object.entries({ dk1: "111111", lt1: "FFFFFF", dk2: "303030", lt2: "EEEEEE", accent1: "35587A", accent2: "B75F40", accent3: "74884E", accent4: "66537D", accent5: "44847B", accent6: "AB7735", hlink: "154A81", folHlink: "65406C" })
    .map(([key, color]) => "<a:" + key + '><a:srgbClr val="' + color + '"/></a:' + key + ">").join("");
  const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const font = '<a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/>';
  const theme = '<a:theme xmlns:a="' + drawing + '" name="Office"><a:themeElements><a:clrScheme name="Office">' + colors + '</a:clrScheme>' +
    '<a:fontScheme name="Office"><a:majorFont>' + font + '</a:majorFont><a:minorFont>' + font + '</a:minorFont></a:fontScheme>' +
    '<a:fmtScheme name="Office"><a:fillStyleLst>' + fill.repeat(3) + '</a:fillStyleLst><a:lnStyleLst>' +
    ('<a:ln w="12700">' + fill + '</a:ln>').repeat(3) + '</a:lnStyleLst><a:effectStyleLst>' +
    '<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(3) + '</a:effectStyleLst><a:bgFillStyleLst>' + fill.repeat(3) +
    '</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>';
  return office("ppt/presentation.xml", {
    "ppt/presentation.xml": ["presentationml.presentation.main", "<p:presentation" + attrs +
      '><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst>' +
      '<p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>'],
    "ppt/slides/slide1.xml": ["presentationml.slide", "<p:sld" + attrs + ">" + empty + "</p:sld>"],
    "ppt/slideLayouts/slideLayout1.xml": ["presentationml.slideLayout", "<p:sldLayout" + attrs + ' type="blank" preserve="1">' + empty + "</p:sldLayout>"],
    "ppt/slideMasters/slideMaster1.xml": ["presentationml.slideMaster", "<p:sldMaster" + attrs + ">" + empty +
      '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>' +
      '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>'],
    "ppt/theme/theme1.xml": ["theme", theme],
  }, {
    "ppt/_rels/presentation.xml.rels": links(["slideMaster", "slideMasters/slideMaster1.xml"], ["slide", "slides/slide1.xml"]),
    "ppt/slides/_rels/slide1.xml.rels": links(["slideLayout", "../slideLayouts/slideLayout1.xml"]),
    "ppt/slideLayouts/_rels/slideLayout1.xml.rels": links(["slideMaster", "../slideMasters/slideMaster1.xml"]),
    "ppt/slideMasters/_rels/slideMaster1.xml.rels": links(["slideLayout", "../slideLayouts/slideLayout1.xml"], ["theme", "../theme/theme1.xml"]),
  });
}

export function blankFile(kind: BlankKind): Buffer {
  switch (kind) {
    // FigCraft v0.20 (vendor/craft/pins.json), crates/format and crates/doc: one empty page, no assets or history.
    case "figcraft": return archive({ "document.json": JSON.stringify({
      format: "figcraft", version: 1, name: "Untitled", pages: [1], current_page: 1, next_id: 2,
      nodes: { "1": { id: 1, name: "Page 1", type: "page", width: 0, height: 0 } },
    }) }, "");
    case "whiteboard": return Buffer.from(JSON.stringify({ version: 1, items: [], arrows: [] }));
    case "datapage": return Buffer.from(JSON.stringify({ version: 1, columns: [], rows: [] }));
    case "svg": return Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720" viewBox="0 0 1280 720"></svg>');
    case "docx": return office("word/document.xml", {
      "word/document.xml": ["wordprocessingml.document.main", '<w:document xmlns:w="' + ns + '/wordprocessingml/2006/main"><w:body><w:p/><w:sectPr/></w:body></w:document>'],
    });
    case "xlsx": {
      const sheet = ns + "/spreadsheetml/2006/main";
      return office("xl/workbook.xml", {
        "xl/workbook.xml": ["spreadsheetml.sheet.main", '<workbook xmlns="' + sheet + '" xmlns:r="' + rel + '"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>'],
        "xl/worksheets/sheet1.xml": ["spreadsheetml.worksheet", '<worksheet xmlns="' + sheet + '"><sheetData/></worksheet>'],
      }, { "xl/_rels/workbook.xml.rels": links(["worksheet", "worksheets/sheet1.xml"]) });
    }
    case "pptx": return slides();
  }
}
