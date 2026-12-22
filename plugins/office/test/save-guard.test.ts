// The save guard (shared/save-guard.ts): what counts as content, how a package is compared with the one the editor
// produced, and what is said at open. Every package here is built by test/package.ts, stored or deflated.
import { describe, expect, test } from "bun:test";
import { buildManifest, checkSave, describeMissing, lostInRoundTrip, openNotes, readDirectory, refusalLine, refusalText, SAVE_REFUSED_LINE, scanOpen, sha256Hex, sha256Plain, UNCHECKED_LINE } from "../shared/save-guard";
import { CT, makePackage, noise, zip, type Part, type Pkg } from "./package";

const picture = (path: string, seed: number, from?: string): Part => ({ path, rel: "image", ct: CT.png, data: noise(seed), ...(from !== undefined ? { from } : {}) });
const SEPARATORS = `<w:footnotes xmlns:w="x"><w:footnote w:type="separator" w:id="-1"><w:p/></w:footnote><w:footnote w:type="continuationSeparator" w:id="0"><w:p/></w:footnote></w:footnotes>`;
const NOTES = `<w:footnotes xmlns:w="x"><w:footnote w:type="separator" w:id="-1"><w:p/></w:footnote><w:footnote w:id="1"><w:p><w:r><w:t>a note</w:t></w:r></w:p></w:footnote></w:footnotes>`;
const docx = (parts: Part[], extra: Partial<Pkg> = {}) => makePackage({ format: "docx", parts, ...extra });

async function verdict(original: Uint8Array, saved: Uint8Array) {
  const m = await buildManifest(original);
  expect(m).toBeDefined();
  return checkSave(m!, saved);
}

describe("the zip and the hash", () => {
  test("SHA-256 in plain code matches the known value and the platform's", async () => {
    expect(sha256Plain(new TextEncoder().encode("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    const big = noise(7, 100_003);
    expect(sha256Plain(big)).toBe(await sha256Hex(big));
    expect(sha256Plain(new Uint8Array(0))).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });

  test("a package is read the same stored or deflated", async () => {
    const parts = [picture("word/media/image1.png", 1), { path: "word/comments.xml", rel: "comments", ct: CT.comments, data: "<c/>" }];
    const a = await buildManifest(await docx(parts));
    const b = await buildManifest(await docx(parts, { deflate: true }));
    expect(a).toBeDefined();
    expect(b).toEqual(a);
    expect(a!.format).toBe("docx");
    expect(Object.values(a!.hashes)).toEqual(["pictures"]);
    expect(a!.counts).toEqual({ "comments|comments": 1 });
    expect(readDirectory(await docx(parts))!.map((e) => e.name)).toContain("word/media/image1.png");
  });

  test("bytes that aren't an Office package have no manifest: a cut zip, text, an .odt", async () => {
    expect(await buildManifest(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]))).toBeUndefined();
    expect(await buildManifest(new TextEncoder().encode("hello, this is not a zip file at all, no"))).toBeUndefined();
    const odt = await zip(new Map<string, string | Uint8Array>([["mimetype", "application/vnd.oasis.opendocument.text"], ["content.xml", "<x/>"]]), false);
    expect(await buildManifest(odt)).toBeUndefined();
  });
});

describe("what a save may keep", () => {
  test("a picture the editor renamed is kept: its bytes are still there", async () => {
    const original = await docx([picture("word/media/image1.png", 1), picture("word/media/image2.png", 2)]);
    const saved = await docx([picture("word/media/rId9.png", 2), picture("word/media/rId8.png", 1)]);
    expect((await verdict(original, saved)).ok).toBe(true);
  });

  test("a picture whose bytes are gone is refused, and says which (a changed picture is a lost one)", async () => {
    const original = await docx([picture("word/media/image1.png", 1), picture("word/media/image2.png", 2)]);
    const one = await verdict(original, await docx([picture("word/media/image1.png", 1)]));
    expect(one).toEqual({ ok: false, kinds: "pictures", how: "removed" });
    const both = await verdict(original, await docx([picture("word/media/image1.png", 11), picture("word/media/image2.png", 22)]));
    expect(both).toEqual({ ok: false, kinds: "pictures (2)", how: "removed" });
  });

  test("a picture used twice that the editor stores once is not lost", async () => {
    const original = await docx([picture("word/media/image1.png", 5), picture("word/media/image2.png", 5)]);
    expect((await verdict(original, await docx([picture("word/media/image1.png", 5)]))).ok).toBe(true);
  });

  test("a part nothing points at is not content: dropping it is fine; the package's thumbnail neither", async () => {
    const original = await docx([picture("word/media/image1.png", 1)], {
      loose: [{ path: "word/media/leftover.png", data: noise(9) }, { path: "word/comments.xml", data: "<c/>" }],
      root: [{ path: "docProps/thumbnail.jpeg", rel: "http://schemas.openxmlformats.org/package/2006/relationships/metadata/thumbnail", ct: CT.thumb, data: noise(3) }],
    });
    const m = await buildManifest(original);
    expect(Object.values(m!.hashes)).toEqual(["pictures"]);
    expect(m!.counts).toEqual({});
    expect((await verdict(original, await docx([picture("word/media/image1.png", 1)]))).ok).toBe(true);
  });

  test("a comments part that is gone is refused; one that moved is not", async () => {
    const comments: Part = { path: "word/comments.xml", rel: "comments", ct: CT.comments, data: "<c/>" };
    const original = await docx([picture("word/media/image1.png", 1), comments]);
    expect(await verdict(original, await docx([picture("word/media/image1.png", 1)]))).toEqual({ ok: false, kinds: "comments", how: "removed" });
    expect((await verdict(original, await docx([picture("word/media/image1.png", 1), { ...comments, path: "word/annotations.xml" }]))).ok).toBe(true);
  });

  test("the kinds are told in a fixed order, with a count past one", async () => {
    const original = await docx([picture("word/media/a.png", 1), picture("word/media/b.png", 2), { path: "word/comments.xml", rel: "comments", ct: CT.comments, data: "<c/>" }, { path: "word/footnotes.xml", rel: "footnotes", ct: CT.xml, data: NOTES }]);
    const v = await verdict(original, await docx([]));
    expect(v).toEqual({ ok: false, kinds: "comments, footnotes, pictures (2)", how: "removed" });
    expect(refusalText("pictures (2), comments")).toBe(`${SAVE_REFUSED_LINE} (missing: pictures (2), comments)`);
    expect(describeMissing([{ label: "pictures", n: 2 }, { label: "comments", n: 1 }])).toBe("pictures (2), comments");
  });

  test("the footnotes and endnotes parts Word puts in every document, holding only separators, are not content", async () => {
    const empty = await docx([picture("word/media/image1.png", 1), { path: "word/footnotes.xml", rel: "footnotes", ct: CT.xml, data: SEPARATORS }, { path: "word/endnotes.xml", rel: "endnotes", ct: CT.xml, data: SEPARATORS.replace(/footnote/g, "endnote") }]);
    expect((await buildManifest(empty))!.counts).toEqual({});
    expect((await verdict(empty, await docx([picture("word/media/image1.png", 1)]))).ok).toBe(true);
    const real = await docx([{ path: "word/footnotes.xml", rel: "footnotes", ct: CT.xml, data: NOTES }]);
    expect((await buildManifest(real))!.counts).toEqual({ "footnotes|footnotes": 1 });
    expect(await verdict(real, empty)).toEqual({ ok: false, kinds: "footnotes", how: "removed" });
  });

  test("a 3D model, a slicer, a chart and an embedded object are each content", async () => {
    const original = await makePackage({
      format: "xlsx",
      parts: [
        { path: "xl/slicers/slicer1.xml", rel: "http://schemas.microsoft.com/office/2007/relationships/slicer", ct: CT.slicer, data: "<s/>" },
        { path: "xl/drawings/drawing1.xml", rel: "drawing", ct: CT.xml, data: "<d/>" },
        { path: "xl/charts/chart1.xml", rel: "chart", ct: CT.chart, data: "<c/>", from: "xl/drawings/drawing1.xml" },
        { path: "xl/embeddings/book.xlsx", rel: "package", ct: CT.ole, data: noise(4), from: "xl/charts/chart1.xml" },
        { path: "xl/media/model.glb", rel: "http://schemas.microsoft.com/office/2017/06/relationships/model3d", ct: CT.model, data: noise(6), from: "xl/drawings/drawing1.xml" },
      ],
    });
    const m = await buildManifest(original);
    expect(m!.counts).toEqual({ "slicers|slicer": 1, "charts|chart": 1 });
    expect(Object.values(m!.hashes).sort()).toEqual(["3D models", "embedded objects"]);
    const bare = await makePackage({ format: "xlsx", parts: [{ path: "xl/drawings/drawing1.xml", rel: "drawing", ct: CT.xml, data: "<d/>" }] });
    expect(await verdict(original, bare)).toEqual({ ok: false, kinds: "charts, slicers, embedded objects, 3D models", how: "removed" });
  });

  test("media reached by Microsoft's media relationship is audio or video by its content type", async () => {
    const original = await makePackage({
      format: "pptx",
      parts: [
        { path: "ppt/media/a.m4a", rel: "http://schemas.microsoft.com/office/2007/relationships/media", ct: "audio/mp4", data: noise(1) },
        { path: "ppt/media/v.mp4", rel: "http://schemas.microsoft.com/office/2007/relationships/media", ct: "video/mp4", data: noise(2) },
      ],
    });
    expect(Object.values((await buildManifest(original))!.hashes).sort()).toEqual(["audio", "video"]);
  });

  test("a cycle of relationships ends", async () => {
    const original = await makePackage({
      format: "docx",
      parts: [{ path: "word/styles.xml", rel: "styles", ct: CT.xml, data: "<s/>" }, { path: "word/styles.xml", rel: "styles", ct: CT.xml, data: "<s/>", from: "word/styles.xml" }],
    });
    expect(await buildManifest(original)).toBeDefined();
  });
});

describe("what open says", () => {
  test("a Strict .xlsx keeps nothing in Sheets: its save is refused, even with every part present", async () => {
    const strict = await makePackage({ format: "xlsx", strict: true, parts: [{ path: "xl/media/image1.png", rel: "image", ct: CT.png, data: noise(1), from: "xl/workbook.xml" }] });
    const m = (await buildManifest(strict))!;
    expect(m.strict).toBe(true);
    expect(scanOpen(m)).toEqual({ warnings: [], cannotKeep: ["Strict Open XML"] });
    expect(openNotes(scanOpen(m))).toEqual([`${SAVE_REFUSED_LINE} (Strict Open XML).`]);
    expect(await checkSave(m, strict)).toEqual({ ok: false, kinds: "Strict Open XML", how: "removed" });
  });

  test("a Strict .docx with a picture only warns: Documents saves it as ordinary Open XML, the picture kept", async () => {
    const strict = await docx([picture("word/media/image1.png", 1)], { strict: true });
    const m = (await buildManifest(strict))!;
    expect(m.strict).toBe(true);
    expect(Object.values(m.hashes)).toEqual(["pictures"]);
    expect(scanOpen(m)).toEqual({ warnings: ["This is a Strict Open XML file: Documents saves it as ordinary Open XML."], cannotKeep: [] });
    const transitional = await docx([picture("word/media/rId5.png", 1)]);
    const v = await checkSave(m, transitional);
    expect(v.ok).toBe(true);
    // The next save is compared with what the file holds now: an ordinary one.
    if (v.ok) expect(v.next.strict).toBe(false);
  });

  test("equations in a .pptx are not kept: the save is refused; a slide without one is fine", async () => {
    const slide = (body: string): Part => ({ path: "ppt/slides/slide1.xml", rel: "slide", ct: CT.slide, data: `<p:sld xmlns:p="x" xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">${body}</p:sld>` });
    const plain = await makePackage({ format: "pptx", parts: [slide("<p:sp/>")] });
    expect(scanOpen((await buildManifest(plain))!).cannotKeep).toEqual([]);
    for (const body of ["<a14:m><m:oMathPara><m:oMath><m:r><m:t>x</m:t></m:r></m:oMath></m:oMathPara></a14:m>", "<m:oMath/>", "<a14:m/>"]) {
      const withMath = await makePackage({ format: "pptx", parts: [slide(body)] });
      const m = (await buildManifest(withMath))!;
      expect(m.equations).toBe(true);
      expect(scanOpen(m).cannotKeep).toEqual(["equations"]);
      expect(await checkSave(m, plain)).toEqual({ ok: false, kinds: "equations", how: "removed" });
    }
  });

  test("a prefix other than a14 for the 2010 drawing namespace is still found", async () => {
    const p = await makePackage({ format: "pptx", parts: [{ path: "ppt/slides/slide1.xml", rel: "slide", ct: CT.slide, data: `<p:sld xmlns:w="http://schemas.microsoft.com/office/drawing/2010/main"><w:m/></p:sld>` }] });
    expect((await buildManifest(p))!.equations).toBe(true);
  });

  test("a Strict .pptx without equations only warns", async () => {
    const m = (await buildManifest(await makePackage({ format: "pptx", strict: true })))!;
    expect(scanOpen(m)).toEqual({ warnings: ["This is a Strict Open XML file: Slides saves it as ordinary Open XML."], cannotKeep: [] });
  });
});

describe("an unreadable saved package", () => {
  test("is refused: nothing is known of what it holds", async () => {
    const original = (await buildManifest(await docx([picture("word/media/image1.png", 1)])))!;
    expect(await checkSave(original, new Uint8Array([1, 2, 3]))).toEqual({ ok: false, kinds: "the saved package couldn't be read", how: "unchecked" });
  });
});

describe("the editor's round trip", () => {
  test("what the editor failed to take in is what the untouched round trip lacks; a deletion made after it never shows", async () => {
    const original = (await buildManifest(await docx([picture("word/media/a.png", 1), picture("word/media/b.png", 2), { path: "word/comments.xml", rel: "comments", ct: CT.comments, data: "<c/>" }])))!;
    const kept = (await buildManifest(await docx([picture("word/media/x1.png", 1), picture("word/media/x2.png", 2), { path: "word/c.xml", rel: "comments", ct: CT.comments, data: "<c/>" }])))!;
    expect(lostInRoundTrip(original, kept)).toBe("");
    const lost = (await buildManifest(await docx([picture("word/media/x1.png", 1)])))!;
    expect(lostInRoundTrip(original, lost)).toBe("comments, pictures");
  });
});

const IMAGE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image";

describe("a package's XML is read in one pass", () => {
  test("a relationships part of 300000 tags that never end is read in moments, with the pictures before it", async () => {
    const bytes = await makePackage({ format: "docx", parts: [picture("word/media/a.png", 1)], rootTail: `<Relationship Id="a" `.repeat(300_000), deflate: true });
    const t = Date.now();
    const m = await buildManifest(bytes);
    expect(Date.now() - t).toBeLessThan(5000);
    expect(Object.values(m!.hashes)).toEqual(["pictures"]);
  });

  test("a tag with one word of two million letters and no value is read in moments", async () => {
    const bytes = await makePackage({ format: "docx", parts: [picture("word/media/a.png", 1)], rootTail: `<Relationship Id="x" ${"a".repeat(2_000_000)}/>`, deflate: true });
    const t = Date.now();
    const m = await buildManifest(bytes);
    expect(Date.now() - t).toBeLessThan(5000);
    expect(Object.values(m!.hashes)).toEqual(["pictures"]);
  });

  test("a character reference that is no code point stays as written: the package is still read", async () => {
    const bytes = await makePackage({ format: "docx", parts: [picture("word/media/a.png", 1)], rootTail: `<Relationship Id="q" Type="${IMAGE}" Target="&#x7FFFFFF;"/><Relationship Id="r" Type="${IMAGE}" Target="&#99999999999999999999;"/>` });
    expect(Object.values((await buildManifest(bytes))!.hashes)).toEqual(["pictures"]);
  });

  test("the root's own tag is not a relationship, and a comment holding one is not either", async () => {
    const bytes = await makePackage({ format: "docx", parts: [picture("word/media/a.png", 1)], rootTail: `<!-- <Relationship Id="c" Type="${IMAGE}" Target="word/media/b.png"/> -->` });
    expect(Object.keys((await buildManifest(bytes))!.hashes)).toHaveLength(1);
  });

  test("a part reached by two spellings that differ in case is one part", async () => {
    const comments = (path: string): Part => ({ path, rel: "comments", ct: CT.comments, data: "<c/>" });
    const m = await buildManifest(await docx([comments("word/comments.xml"), comments("word/Comments.xml")]));
    expect(m!.counts).toEqual({ "comments|comments": 1 });
  });
});

describe("what a package costs to read", () => {
  test("a package that inflates past the total budget comes back partial", async () => {
    const bytes = await docx([{ path: "word/media/a.png", rel: "image", ct: CT.png, data: noise(1, 5000) }, { path: "word/media/b.png", rel: "image", ct: CT.png, data: noise(2, 5000) }]);
    expect((await buildManifest(bytes))!.partial).toBe(false);
    const m = await buildManifest(bytes, { total: 4000 });
    expect(m!.partial).toBe(true);
    expect(m!.unread).toBeGreaterThan(0);
  });

  test("a part over the part cap is not read, is counted, and is said at open; the rest still compares", async () => {
    const bytes = await docx([{ path: "word/media/big.png", rel: "image", ct: CT.png, data: noise(1, 5000) }, { path: "word/comments.xml", rel: "comments", ct: CT.comments, data: "<c/>" }]);
    const m = (await buildManifest(bytes, { part: 1000 }))!;
    expect(m.partial).toBe(false);
    expect(m.unread).toBe(1);
    expect(m.hashes).toEqual({});
    expect(m.counts).toEqual({ "comments|comments": 1 });
    expect(openNotes(scanOpen(m))).toEqual(["1 part of this document is too large or locked for MOSS to read, so a save isn't checked for what it holds."]);
    expect(openNotes(scanOpen({ ...m, unread: 3 }))).toEqual(["3 parts of this document are too large or locked for MOSS to read, so a save isn't checked for what they hold."]);
  });

  test("an encrypted part is not read and is counted", async () => {
    const bytes = await docx([{ path: "word/media/a.png", rel: "image", ct: CT.png, data: noise(1) }]);
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let p = v.getUint32(bytes.length - 22 + 16, true);
    while (v.getUint32(p, true) === 0x02014b50) {
      const nameLen = v.getUint16(p + 28, true);
      if (new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLen)) === "word/media/a.png") v.setUint16(p + 8, v.getUint16(p + 8, true) | 1, true);
      p += 46 + nameLen + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
    }
    const m = (await buildManifest(bytes))!;
    expect(m.unread).toBe(1);
    expect(m.hashes).toEqual({});
  });
});

describe("the refusal lines", () => {
  test("a document the editor can't keep says the gate line; a save compared with the original says what it would remove; an unchecked one says so", () => {
    expect(refusalLine({ kinds: "pictures" })).toBe(SAVE_REFUSED_LINE);
    expect(refusalLine({ kinds: "pictures (2), comments", how: "removed" })).toBe("This save would remove content the original has (pictures (2), comments): if you removed it on purpose, use Save as");
    expect(refusalLine({ kinds: "", how: "unchecked" })).toBe(UNCHECKED_LINE);
    expect(refusalText({ kinds: "pictures", how: "removed" })).toBe(refusalLine({ kinds: "pictures", how: "removed" }));
  });
});
