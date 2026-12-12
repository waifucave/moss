// The save rules, pure.
import { describe, expect, test } from "bun:test";
import { appById } from "../shared/apps";
import { copyFormat, looksLike, noteFor, planSave, routeSaveEvent, SVG_NOTE } from "../shared/save";

const vector = appById("vectorcraft")!;
const pdf = appById("pdfcraft")!;

describe("planSave", () => {
  for (const ext of ["svg", "ai", "eps", "pdf", "vectorcraft"]) {
    test(`Vector: a .${ext} opened from a path is never written in place: Save as .svg`, () => {
      const p = planSave(vector, { name: `A.${ext}`, target: { kind: "path", path: `home/S/A.${ext}` } });
      expect(p).toMatchObject({ action: "save-as", suggestedName: "A.svg" });
    });
  }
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
