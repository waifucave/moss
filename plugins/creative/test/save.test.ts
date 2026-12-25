// The save rules, pure.
import { describe, expect, test } from "bun:test";
import { appById, FIG_COPY, JSON_READ_ONLY } from "../shared/apps";
import { copyFormat, inPlaceRefusal, keptWords, looksLike, noteFor, planSave, routeSaveEvent, SVG_NOTE } from "../shared/save";

const vector = appById("vectorcraft")!;
const pdf = appById("pdfcraft")!;
const design = appById("figcraft")!;
const photo = appById("photocraft")!;

describe("planSave", () => {
  for (const ext of ["svg", "ai", "eps", "pdf", "vectorcraft"]) {
    test(`Vector: a .${ext} opened from a path is never written in place: Save as .svg`, () => {
      const p = planSave(vector, { name: `A.${ext}`, target: { kind: "path", path: `home/S/A.${ext}` } });
      expect(p).toMatchObject({ action: "save-as", suggestedName: "A.svg" });
    });
  }
  test("Vector: the .svg the person picked in Save as is written by the next Save; a read-only pick isn't", () => {
    const target = { kind: "grant", token: "g", name: "A.svg", writable: true } as const;
    expect(planSave(vector, { name: "A.svg", target })).toEqual({ action: "write", target, format: "svg" });
    expect(planSave(vector, { name: "A.svg", target: { ...target, writable: false } }).action).toBe("save-as");
  });
  test("the .svg's Save as sheet carries the notice, word for word; other formats carry none", () => {
    expect(planSave(vector, { name: "A.svg", target: { kind: "path", path: "x/A.svg" } })).toMatchObject({ note: SVG_NOTE });
    expect(SVG_NOTE).toBe("The artwork is kept; the file's markup is rewritten: shapes, transforms, layers and ids may change");
    expect(noteFor(vector, "A.ai")).toBeUndefined();
    expect(noteFor(pdf, "A.svg")).toBeUndefined();
  });
  test("PDF: a .pdf opened from a path is saved in place; a picked read-only file or a new document goes to Save as", () => {
    expect(planSave(pdf, { name: "A.pdf", target: { kind: "path", path: "home/S/A.pdf" } })).toEqual({ action: "write", target: { kind: "path", path: "home/S/A.pdf" }, format: "pdf" });
    expect(planSave(pdf, { name: "A.pdf", target: { kind: "grant", token: "g", name: "A.pdf", writable: false } }).action).toBe("save-as");
    expect(planSave(pdf, { name: "A.pdf", target: { kind: "grant", token: "g", name: "A.pdf", writable: true } }).action).toBe("write");
    expect(planSave(pdf, { name: "" }).action).toBe("save-as");
  });
});

describe("copyFormat and the file checks", () => {
  test("Vector saves .svg only; PDF .pdf only", () => {
    expect(copyFormat(vector, "x/a.svg")).toEqual({ format: "svg" });
    expect("refused" in copyFormat(vector, "x/a.vectorcraft")).toBe(true);
    expect("refused" in copyFormat(vector, "x/a.pdf")).toBe(true);
    expect(copyFormat(pdf, "x/a.pdf")).toEqual({ format: "pdf" });
    expect("refused" in copyFormat(pdf, "x/a.svg")).toBe(true);
  });
  test("looksLike: the PDF header and the svg tag", () => {
    expect(looksLike("pdf", new TextEncoder().encode("%PDF-1.7 x"))).toBe(true);
    expect(looksLike("pdf", new TextEncoder().encode("hello"))).toBe(false);
    expect(looksLike("svg", new TextEncoder().encode('<?xml version="1.0"?><svg xmlns="x"></svg>'))).toBe(true);
    expect(looksLike("svg", new TextEncoder().encode("<html></html>"))).toBe(false);
  });
  test("a PDF save event is ours only in the format asked and for the document opened", () => {
    const names = new Set(["a.pdf"]);
    expect(routeSaveEvent({ name: "A.pdf", size: 1 }, { format: "pdf", names })).toBe("use");
    expect(routeSaveEvent({ name: "B.pdf", size: 1 }, { format: "pdf", names })).toBe("other");
    expect(routeSaveEvent({ name: "A.pdf", size: 1 }, undefined)).toBe("hold");
    expect(routeSaveEvent({ name: "A.png", size: 1 }, { format: "pdf", names })).toBe("hold");
  });
});

describe("Design: a .figcraft in place, a .fig and a .json never", () => {
  test("planSave: a .figcraft is written in place; a .fig and a .json go to Save as .figcraft with their own sentence; a read-only pick or a new document too", () => {
    expect(planSave(design, { name: "A.figcraft", target: { kind: "path", path: "home/S/A.figcraft" } })).toEqual({ action: "write", target: { kind: "path", path: "home/S/A.figcraft" }, format: "figcraft" });
    expect(planSave(design, { name: "D.fig", target: { kind: "path", path: "home/S/D.fig" } })).toEqual({ action: "save-as", suggestedName: "D.figcraft", reason: FIG_COPY });
    expect(planSave(design, { name: "R.json", target: { kind: "path", path: "home/S/R.json" } })).toEqual({ action: "save-as", suggestedName: "R.figcraft", reason: JSON_READ_ONLY });
    expect(planSave(design, { name: "A.figcraft", target: { kind: "grant", token: "g", name: "A.figcraft", writable: false } }).action).toBe("save-as");
    expect(planSave(design, { name: "" }).action).toBe("save-as");
  });
  test("the sentences are exact, and only an app that writes in place has them", () => {
    expect(FIG_COPY).toBe("a .fig is opened as a copy; save as .figcraft, or export a .fig under another name");
    expect(inPlaceRefusal(design, "x/D.FIG")).toBe(FIG_COPY);
    expect(inPlaceRefusal(design, "x/R.json")).toBe(JSON_READ_ONLY);
    expect(inPlaceRefusal(design, "x/A.figcraft")).toBeUndefined();
    expect(inPlaceRefusal(vector, "x/A.fig")).toBeUndefined();
  });
  test("copyFormat: .figcraft is a Save as, the others are exports, anything else is refused with the list", () => {
    expect(copyFormat(design, "x/a.figcraft")).toEqual({ format: "figcraft" });
    for (const e of ["fig", "png", "jpg", "webp", "svg", "pdf"]) expect(copyFormat(design, `x/a.${e}`)).toEqual({ format: e });
    const no = copyFormat(design, "x/a.bmp");
    expect("refused" in no && no.refused).toContain(".figcraft, .fig, .png, .jpg, .webp, .svg or .pdf");
  });
  test("looksLike: the ZIP of a .figcraft or .fig, a PNG, a JPEG, a WebP", () => {
    const zip = Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0, 0]);
    expect(looksLike("figcraft", zip) && looksLike("fig", zip)).toBe(true);
    expect(looksLike("figcraft", new TextEncoder().encode("hello"))).toBe(false);
    expect(looksLike("png", Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe(true);
    expect(looksLike("png", zip)).toBe(false);
    expect(looksLike("jpg", Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe(true);
    expect(looksLike("webp", new TextEncoder().encode("RIFF1234WEBPVP8 "))).toBe(true);
  });
});

describe("Photo: a .psd in place, a picture kept as it is", () => {
  test("the first Save of a picture goes to a .psd beside it, in its own folder; of a .psd, over itself", () => {
    expect(planSave(photo, { name: "Sea.png", target: { kind: "path", path: "home/S/a.b/Sea.png" } })).toEqual({ action: "beside", path: "home/S/a.b/Sea.psd", format: "psd", suggestedName: "Sea.psd" });
    expect(planSave(photo, { name: "Sea.JPG", target: { kind: "path", path: "Sea.JPG" } })).toMatchObject({ action: "beside", path: "Sea.psd" });
    const psd = { kind: "path", path: "home/S/Sea.psd" } as const;
    expect(planSave(photo, { name: "Sea.psd", target: psd })).toEqual({ action: "write", target: psd, format: "psd" });
  });
  test("a picture picked with Open… and a new one ask where, as a .psd", () => {
    expect(planSave(photo, { name: "Sea.png", target: { kind: "grant", token: "g", name: "Sea.png", writable: false } })).toMatchObject({ action: "save-as", suggestedName: "Sea.psd" });
    expect(planSave(photo, { name: "" })).toMatchObject({ action: "save-as", suggestedName: "Picture.psd" });
  });
  test("what it says of the picture that is kept", () => {
    expect(keptWords("Sea.png", "Sea.psd")).toBe("Sea.png stays as it is; the work is saved beside it as Sea.psd");
  });
  test("a copy may be any of the picture formats, by the name's ending; anything else is refused with the list", () => {
    for (const e of ["psd", "png", "jpg", "jpeg", "webp", "tif", "bmp", "gif"]) expect(copyFormat(photo, `x/a.${e}`)).toEqual({ format: e });
    expect("refused" in copyFormat(photo, "x/a.svg")).toBe(true);
  });
  test("each format is known by its beginning", () => {
    const text = (s: string) => new TextEncoder().encode(s);
    for (const [format, start] of [["psd", "8BPS\0\x01"], ["gif", "GIF89a."], ["bmp", "BM......"], ["tif", "II*\0...."], ["tiff", "MM\0*...."]] as const) {
      expect(looksLike(format, text(start)), format).toBe(true);
      expect(looksLike(format, text("<html></html>")), format).toBe(false);
    }
    expect(looksLike("jpeg", Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe(true);
  });
});
