// Which document an editor shows, from what it says about itself: what counts as the file Office handed over, in each
// editor's own shape, and that a save event's name is checked against the document's names.
import { describe, expect, test } from "bun:test";
import { bind, isBound, judgeOpen, readSnapshot, titleIs, type DocRef, type Snapshot } from "../client/identity";
import { routeSaveEvent } from "../shared/save";

const snap = (docs: DocRef[], via = "test"): Snapshot => ({ docs, ...(docs.find((d) => d.active) !== undefined ? { active: docs.find((d) => d.active)! } : {}), via });

describe("reading the editor's documents", () => {
  test("WordCraft: view.switchWindows; GridCraft: window.list; DeckCraft: the shown deck's path and ui.inspect's documents", async () => {
    const word = await readSnapshot("wordcraft", async () => ({ documents: [{ id: 1, title: "A.docx", path: null, dirty: false, active: false }, { id: 2, title: "B.docx", path: "B.docx", dirty: true, active: true }] }));
    expect(word.active).toEqual({ key: "2", title: "B.docx", path: "B.docx", dirty: true, active: true });
    expect(word.docs.length).toBe(2);
    const grid = await readSnapshot("gridcraft", async () => [{ window: 4, doc: 3, index: 0, title: "Q.xlsx:1", dirty: false, active: true, hidden: false }, { window: 5, doc: 3, index: 0, title: "Q.xlsx:2", dirty: false, active: false, hidden: true }]);
    expect(grid.docs.map((d) => d.key)).toEqual(["4"]);
    expect(grid.active?.title).toBe("Q.xlsx:1");
    const deck = await readSnapshot("deckcraft", async (m) => (m === "docInspect" ? { path: "Talk.pptx", dirty: true } : { documents: [{ title: "Talk.pptx", dirty: true, path: "Talk.pptx" }] }));
    expect(deck.active).toEqual({ path: "Talk.pptx", title: "Talk.pptx", dirty: true, active: true });
    await expect(readSnapshot("wordcraft", async () => ({ nope: true }))).rejects.toThrow("listed no documents");
  });

  test("DeckCraft: the shown deck's file under another field name still identifies it", async () => {
    const deck = await readSnapshot("deckcraft", async (m) => (m === "docInspect" ? { file: "Talk.pptx" } : { documents: [] }));
    expect(deck.active).toMatchObject({ path: "Talk.pptx", title: "Talk.pptx" });
  });
});

describe("what confirms an open", () => {
  const before = snap([{ key: "1", title: "Report.docx", dirty: true, active: true }]);

  test("a new document that is shown and called the file's name", () => {
    const after = snap([{ key: "1", title: "Report.docx", dirty: true }, { key: "2", title: "Fixture.docx", active: true }]);
    expect(judgeOpen(before, after, "Fixture.docx")).toEqual({ confirmed: { key: "2", title: "Fixture.docx", active: true } });
  });

  test("a blank document the open took the place of counts: same id, new title", () => {
    const blank = snap([{ key: "1", title: "Untitled", active: true }]);
    expect(judgeOpen(blank, snap([{ key: "1", title: "Fixture.docx", active: true }]), "Fixture.docx")).toHaveProperty("confirmed");
  });

  test("the old document still shown, the new one beside it: it is to be made active, not taken as the open", () => {
    const after = snap([{ key: "1", title: "Report.docx", dirty: true, active: true }, { key: "2", title: "Fixture.docx" }]);
    expect(judgeOpen(before, after, "Fixture.docx")).toEqual({ hidden: { key: "2", title: "Fixture.docx" } });
  });

  test("nothing new, or a document under the same name that was already there, is no open", () => {
    expect(judgeOpen(before, before, "Fixture.docx")).toEqual({ none: true });
    expect(judgeOpen(before, before, "Report.docx")).toEqual({ none: true });
    // The same name as before, but a document the editor didn't hold before, is one.
    const again = snap([{ key: "1", title: "Report.docx", dirty: true }, { key: "3", title: "Report.docx", active: true }]);
    expect(judgeOpen(before, again, "Report.docx")).toHaveProperty("confirmed");
  });

  test("a new document of another name isn't the file", () => {
    const after = snap([{ key: "1", title: "Report.docx", dirty: true }, { key: "2", title: "Other.docx", active: true }]);
    expect(judgeOpen(before, after, "Fixture.docx")).toEqual({ none: true });
  });

  test("without ids (DeckCraft): a longer list, or a different shown deck, is a new document", () => {
    const one = snap([{ title: "Old.pptx", path: "Old.pptx", active: true }]);
    expect(judgeOpen(one, snap([{ title: "Old.pptx", path: "Old.pptx" }, { title: "New.pptx", path: "New.pptx", active: true }]), "New.pptx")).toHaveProperty("confirmed");
    expect(judgeOpen(one, snap([{ title: "New.pptx", path: "New.pptx", active: true }]), "New.pptx")).toHaveProperty("confirmed");
    expect(judgeOpen(one, one, "Old.pptx")).toEqual({ none: true });
  });

  test("titles match by file name: a window's :2, a title without its extension, a path from another folder", () => {
    expect(titleIs({ title: "Q.xlsx:2" }, "Q.xlsx")).toBe(true);
    expect(titleIs({ title: "Report" }, "Report.docx")).toBe(true);
    expect(titleIs({ path: "/tmp/x/Report.docx" }, "Report.docx")).toBe(true);
    expect(titleIs({ title: "Report2.docx" }, "Report.docx")).toBe(false);
  });
});

describe("what a save is checked against", () => {
  test("the bound document is the shown one by the editor's id, else by a name they share", () => {
    const b = bind({ key: "2", title: "Fixture.docx" }, "Fixture.docx");
    expect(isBound(b, { key: "2", title: "Renamed.docx" })).toBe(true);
    expect(isBound(b, { key: "1", title: "Fixture.docx" })).toBe(false);
    expect(isBound(bind(undefined, "Talk.pptx"), { path: "Talk.pptx" })).toBe(true);
    expect(isBound(bind(undefined, "Talk.pptx"), { path: "Other.pptx" })).toBe(false);
    expect(isBound(b, undefined)).toBe(false);
  });

  test("a Save of the open file names the document: another name is `other`, whatever saveAs says; a copy is judged by its format", () => {
    const names = new Set(["fixture.docx"]);
    expect(routeSaveEvent({ name: "Fixture.docx", saveAs: false, size: 1 }, { format: "docx", names })).toBe("use");
    expect(routeSaveEvent({ name: "Report.docx", saveAs: false, size: 1 }, { format: "docx", names })).toBe("other");
    expect(routeSaveEvent({ name: "Report.docx", saveAs: true, size: 1 }, { format: "docx", names })).toBe("other");
    expect(routeSaveEvent({ name: "Fixture.docx", saveAs: true, size: 1 }, { format: "docx", names })).toBe("hold");
    expect(routeSaveEvent({ name: "Fixture.pdf", size: 1 }, { format: "docx", names })).toBe("hold");
    expect(routeSaveEvent({ name: "Copy.docx", saveAs: true, size: 1 }, { format: "docx", copy: true, names })).toBe("use");
  });
});
