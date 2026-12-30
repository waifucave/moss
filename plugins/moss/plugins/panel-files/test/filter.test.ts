// The files panel's filter (filter.ts).
import { expect, test } from "bun:test";
import { visiblePaths } from "../client/filter";
import type { FileEntry } from "../client/types";

test("a file is kept whatever its name's case, its accents and the way a Mac spells it, with the folder it is in", () => {
  const entry = (path: string, type: "dir" | "file"): FileEntry => ({ name: path.split("/").at(-1)!, path, type }) as FileEntry;
  const song = `r/music/${"がくふ".normalize("NFD")}.pdf`, menu = "r/Café.md";
  const listing = { r: [entry("r/music", "dir"), entry(menu, "file")], "r/music": [entry(song, "file")] };
  expect(visiblePaths("r", listing, "がくふ")).toEqual(new Set([song, "r/music"]));
  expect(visiblePaths("r", listing, "CAFE")).toEqual(new Set([menu]));
  expect(visiblePaths("r", listing, " ")).toBeUndefined();
});
