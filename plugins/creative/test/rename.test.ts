// "Rename…": what a typed name becomes, and what is refused.
import { describe, expect, test } from "bun:test";
import { renamedPath, renameFile, stemOf } from "../shared/rename";
import { disk } from "./world";

const bytes = new Uint8Array([1]);

describe("the name a file gets", () => {
  test("its folder and its ending stay, given with the ending or without", () => {
    expect(renamedPath("home/mac/Docs/Plan.docx", "Budget")).toBe("home/mac/Docs/Budget.docx");
    expect(renamedPath("home/mac/Docs/Plan.docx", " Budget.DOCX ")).toBe("home/mac/Docs/Budget.docx");
    expect(renamedPath("home/mac/Plan.v2.pdf", "Plan.v3")).toBe("home/mac/Plan.v3.pdf");
    expect(renamedPath("home/mac/notes", "Größe")).toBe("home/mac/Größe");
    expect([stemOf("Plan.v2.pdf"), stemOf(".hidden"), stemOf("notes")]).toEqual(["Plan.v2", ".hidden", "notes"]);
  });

  test("a name no computer takes is refused in plain words", () => {
    for (const typed of ["", "  ", ".docx"]) expect(() => renamedPath("home/mac/Plan.docx", typed)).toThrow("a file needs a name");
    for (const typed of ["a/b", "..\\x", "a:b", "what?"]) expect(() => renamedPath("home/mac/Plan.docx", typed)).toThrow("can't have");
    expect(() => renamedPath("home/mac/Plan.docx", ".secret")).toThrow("start with a dot");
    expect(() => renamedPath("home/mac/Plan.docx", "x".repeat(300))).toThrow("too long");
  });
});

describe("the engine's half", () => {
  test("moves the file, and never over another one", async () => {
    const fs = disk({ "home/mac/A.svg": bytes, "home/mac/B.svg": bytes });
    await expect(renameFile(fs, "home/mac/A.svg", "home/mac/B.svg")).rejects.toThrow("there is already a B.svg here");
    await renameFile(fs, "home/mac/A.svg", "home/mac/C.svg");
    expect([...fs.store.keys()].sort()).toEqual(["home/mac/B.svg", "home/mac/C.svg"]);
    await renameFile(fs, "home/mac/C.svg", "home/mac/c.svg");
    expect(fs.store.has("home/mac/c.svg")).toBe(true);
  });

  test("a rename is no move to another folder and no other kind of file", async () => {
    const fs = disk({ "home/mac/A.svg": bytes });
    for (const to of ["home/mac/other/A.svg", "home/A.svg", "home/mac/A.txt"]) await expect(renameFile(fs, "home/mac/A.svg", to)).rejects.toThrow("folder and its ending");
    expect(fs.store.has("home/mac/A.svg")).toBe(true);
  });
});
