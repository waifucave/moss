// Whether a project records footage is judged from its own item list, never from the flag the editor flips on an item.
import { describe, expect, test } from "bun:test";
import { recordsFootage } from "../shared/ecproj";
import { blankProject, footageProject, projectFile } from "./motion-world";

const enc = (v: unknown) => new TextEncoder().encode(typeof v === "string" ? v : JSON.stringify(v));

describe("a project that records footage", () => {
  test("one with only folders, compositions and solids records none", () => {
    expect(recordsFootage(blankProject(3))).toBe(false);
    expect(recordsFootage(projectFile([{ id: 1, name: "Solids", type: "Folder" }, { id: 2, name: "Red", type: "Solid" }, { id: 3, name: "Main", type: "Comp" }]))).toBe(false);
    expect(recordsFootage(enc({ items: {} }))).toBe(false);
  });

  test("a footage item makes it record footage, whatever its missing flag says", () => {
    expect(recordsFootage(footageProject())).toBe(true);
    for (const missing of [true, false]) expect(recordsFootage(projectFile([{ id: 1, name: "Clip", type: "Footage", path: "Clip.mov", missing }]))).toBe(true);
    expect(recordsFootage(enc({ items: { "1": { kind: { type: "footage" } } } }))).toBe(true);
  });

  test("a proxy is a recorded file too; an array of items is read as the map is", () => {
    expect(recordsFootage(enc({ items: { "1": { kind: { type: "Comp" }, proxy: { footage: { path: "/p.mov" } } } } }))).toBe(true);
    expect(recordsFootage(enc({ items: [{ kind: { type: "Comp" } }, { kind: { type: "Footage" } }] }))).toBe(true);
    expect(recordsFootage(enc({ items: [{ kind: { type: "Comp" } }] }))).toBe(false);
  });

  test("a text that is no project can't be shown to record none", () => {
    expect(recordsFootage(enc("not json"))).toBe(true);
    expect(recordsFootage(enc({ nothing: 1 }))).toBe(true);
    expect(recordsFootage(enc("[]"))).toBe(true);
  });
});
