// The save rules: where a Save writes, when it is a Save as… instead (and in which format), and that a file an editor
// hands over on its own (an export, its own Save As) is never written over the open file.
import { describe, expect, test } from "bun:test";
import { appById, appForFile, appForMediaType, extOf, MEDIA, withExt } from "../shared/apps";
import { copyFormat, looksLike, planSave, routeSaveEvent, saveAsFormat } from "../shared/save";

const sheets = appById("gridcraft")!;
const docs = appById("wordcraft")!;
const slides = appById("deckcraft")!;

describe("Save", () => {
  test("a file opened from a path saves to that path, in its own format", () => {
    expect(planSave(sheets, { name: "Budget.xlsx", target: { kind: "path", path: "home/Studio/p/Budget.xlsx" } })).toEqual({ action: "write", target: { kind: "path", path: "home/Studio/p/Budget.xlsx" }, format: "xlsx" });
    expect(planSave(docs, { name: "Notes.odt", target: { kind: "path", path: "home/Studio/p/Notes.odt" } })).toMatchObject({ action: "write", format: "odt" });
  });

  test("a file picked with Save as… is written there; one picked with Open… is read-only, so Save is a Save as…", () => {
    expect(planSave(slides, { name: "Talk.pptx", target: { kind: "grant", token: "grant:a", name: "Talk.pptx", writable: true } })).toMatchObject({ action: "write", format: "pptx" });
    expect(planSave(slides, { name: "Talk.pptx", target: { kind: "grant", token: "grant:a", name: "Talk.pptx", writable: false } })).toEqual({ action: "save-as", suggestedName: "Talk.pptx", reason: "a file opened with Open… is read-only here" });
  });

  test("a new document is a Save as…, named in the editor's own format", () => {
    expect(planSave(sheets, { name: "" })).toEqual({ action: "save-as", suggestedName: "Workbook.xlsx", reason: "a new document has no file yet" });
    expect(planSave(slides, { name: "Presentation1.deckcraft" })).toMatchObject({ action: "save-as", suggestedName: "Presentation1.pptx" });
  });

  test("a format the editor only reads is a Save as… with the native extension", () => {
    expect(planSave(docs, { name: "Old.doc", target: { kind: "path", path: "home/S/Old.doc" } })).toEqual({ action: "save-as", suggestedName: "Old.docx", reason: "Documents opens .doc files but can't write them" });
    expect(planSave(sheets, { name: "Old.xls", target: { kind: "path", path: "home/S/Old.xls" } })).toMatchObject({ action: "save-as", suggestedName: "Old.xlsx" });
    expect(planSave(sheets, { name: "Data.ods", target: { kind: "path", path: "home/S/Data.ods" } })).toMatchObject({ action: "save-as", suggestedName: "Data.xlsx" });
    expect(planSave(slides, { name: "Deck.ppt", target: { kind: "path", path: "home/S/Deck.ppt" } })).toMatchObject({ action: "save-as", suggestedName: "Deck.pptx" });
  });

  test("Save as… takes only a name the editor writes", () => {
    expect(saveAsFormat(sheets, "x.xlsx")).toEqual({ format: "xlsx" });
    expect(saveAsFormat(docs, "x.odt")).toEqual({ format: "odt" });
    expect(saveAsFormat(sheets, "x.pdf")).toEqual({ refused: "Sheets saves .xlsx files; choose a name ending in .xlsx" });
  });

  test("a bot's copy at a path of its own is made in the format its extension names, if the editor makes one", () => {
    expect(copyFormat(sheets, "home/S/bot/data.csv")).toEqual({ format: "csv" });
    expect(copyFormat(docs, "home/S/bot/report.pdf")).toEqual({ format: "pdf" });
    expect("refused" in copyFormat(slides, "home/S/bot/deck.key")).toBe(true);
  });
});

describe("what an editor hands over", () => {
  test("the Save we asked for is used only in the format we asked for", () => {
    expect(routeSaveEvent({ name: "Budget.xlsx", size: 9 }, { format: "xlsx" })).toBe("use");
    expect(routeSaveEvent({ name: "Talk.pptx", saveAs: false, size: 9 }, { format: "pptx" })).toBe("use");
    // A new deck's own Save names its own format and makes a new file: not ours.
    expect(routeSaveEvent({ name: "Presentation1.deckcraft", saveAs: true, size: 9 }, { format: "pptx" })).toBe("hold");
    expect(routeSaveEvent({ name: "Talk.pptx", saveAs: true, size: 9 }, { format: "pptx" })).toBe("hold");
    // A copy we asked for may come as a new file (WordCraft's export to .docx says saveAs: true): still ours.
    expect(routeSaveEvent({ name: "Copy.docx", saveAs: true, size: 9 }, { format: "docx", copy: true })).toBe("use");
    expect(routeSaveEvent({ name: "Copy.pdf", saveAs: true, size: 9 }, { format: "docx", copy: true })).toBe("hold");
  });

  test("an export never replaces the open file: anything nobody asked for is held", () => {
    expect(routeSaveEvent({ name: "Budget.pdf", saveAs: false, size: 9 }, undefined)).toBe("hold");
    // Even the editor's own Save of the open file's very name: the person's Save writes, not the editor's on its own.
    expect(routeSaveEvent({ name: "Budget.xlsx", size: 9 }, undefined)).toBe("hold");
    expect(routeSaveEvent({ name: "Budget.pdf", size: 9 }, { format: "xlsx" })).toBe("hold");
  });

  test("bytes in a zip format must look like a zip before they're written", () => {
    expect(looksLike("xlsx", new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1]))).toBe(true);
    expect(looksLike("xlsx", new TextEncoder().encode("%PDF-1.7"))).toBe(false);
    expect(looksLike("csv", new TextEncoder().encode("a,b"))).toBe(true);
  });
});

describe("the editors' table", () => {
  test("names and media types reach the right editor", () => {
    expect(appForFile("a/b/Report.DOCX")?.panel).toBe("documents");
    expect(appForFile("x.xls")?.panel).toBe("sheets");
    expect(appForFile("x.ppt")?.panel).toBe("slides");
    expect(appForFile("x.txt")).toBeUndefined();
    expect(appForMediaType(MEDIA.odt)?.panel).toBe("documents");
    expect(appForMediaType(MEDIA.ods)?.panel).toBe("sheets");
    expect(appForMediaType("application/pdf")).toBeUndefined();
    // .odp goes nowhere: Slides (DeckCraft) doesn't open it, though the Files panel names its media type.
    expect(appForMediaType("application/vnd.oasis.opendocument.presentation")).toBeUndefined();
    expect(appForFile("talk.odp")).toBeUndefined();
    expect([extOf("a.b/c"), extOf(".hidden"), extOf("x.Tar.GZ"), withExt("a/b/Old.doc", "docx"), withExt("Plain", "xlsx")]).toEqual(["", "", "gz", "Old.docx", "Plain.xlsx"]);
  });
});
