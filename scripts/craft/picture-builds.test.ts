import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseBuildFile } from "../release/plugin-staging";
import { pictureRuns, previewFile } from "./picture-builds";

test("the picture job accepts one build of each known editor", () => {
  expect([...pictureRuns("figcraft=123, gridcraft=456")]).toEqual([["figcraft", 123], ["gridcraft", 456]]);
  expect([...pictureRuns("vectorcraft=7,pdfcraft=8,lightcraft=9")]).toEqual([["vectorcraft", 7], ["pdfcraft", 8], ["lightcraft", 9]]);
  expect([...pictureRuns("wordcraft=1,deckcraft=2,filmcraft=3,effectcraft=4")]).toEqual([["wordcraft", 1], ["deckcraft", 2], ["filmcraft", 3], ["effectcraft", 4]]);
  for (const input of ["figcraft=0", "constructor=4", "vectorcraft=1,vectorcraft=2", "wordcraft=0", "gridcraft=1,gridcraft=2", "figcraft=12suffix"])
    expect(() => pictureRuns(input)).toThrow();
});

test("previewing the web editor keeps the Sheets desktop binaries and verifies the whole digest list", () => {
  const text = readFileSync(join(import.meta.dir, "../../plugins/office/moss.build.json"), "utf8");
  const files = { "moss-editor.json": "a".repeat(64), "editor.wasm": "b".repeat(64) };
  const log = `2026-01-01T10:00:00.000Z MOSS-DIGESTS ${JSON.stringify(files)}\r\n`;
  const result = previewFile(text, "gridcraft", 456, log);
  const loaded = parseBuildFile(result, "preview");
  expect(loaded.ci.all).toEqual([{
    source: "ci-artifact", workflow: "craft-build.yml", artifact: "craft-gridcraft-web", run: 456, files,
    into: "editors/gridcraft-web",
  }]);
  expect(JSON.parse(result).fetch["darwin-arm64"]).toEqual(JSON.parse(text).fetch["darwin-arm64"]);
  expect(() => previewFile(text, "figcraft", 123, log)).toThrow();
  expect(() => previewFile(text, "gridcraft", 456, log + log)).toThrow();
  expect(() => previewFile(text, "gridcraft", 456, log.replace("b".repeat(64), "short"))).toThrow();
});

test("an editor with no release gets an entry of its own, and the others stay", () => {
  const files = { "moss-editor.json": "a".repeat(64), "editor.wasm": "b".repeat(64) };
  const text = readFileSync(join(import.meta.dir, "../../plugins/creative/moss.build.json"), "utf8");
  const before = JSON.parse(text).fetch.all as { into: string }[];
  const made = JSON.parse(previewFile(text, "photocraft", 9, `2026-01-01T10:00:00.000Z MOSS-DIGESTS ${JSON.stringify(files)}\n`)).fetch.all as { into: string }[];
  expect(made.filter((row) => row.into !== "editors/photocraft-web")).toEqual(before.filter((row) => row.into !== "editors/photocraft-web"));
  expect(made.filter((row) => row.into === "editors/photocraft-web")).toEqual([{
    source: "ci-artifact", workflow: "craft-build.yml", run: 9, artifact: "craft-photocraft-web", files, into: "editors/photocraft-web",
  } as { into: string }]);
});

test("a preview of each editor changes only its own entry in its plugin's build file", () => {
  const files = { "moss-editor.json": "a".repeat(64), "editor.wasm": "b".repeat(64) };
  const log = `2026-01-01T10:00:00.000Z MOSS-DIGESTS ${JSON.stringify(files)}\n`;
  for (const [plugin, id] of [["creative", "figcraft"], ["creative", "vectorcraft"], ["creative", "pdfcraft"], ["creative", "lightcraft"], ["office", "wordcraft"], ["office", "deckcraft"], ["media", "filmcraft"], ["media", "effectcraft"]] as const) {
    const text = readFileSync(join(import.meta.dir, "../../plugins", plugin, "moss.build.json"), "utf8");
    const into = `editors/${id}-web`;
    expect(JSON.parse(previewFile(text, id, 456, log)).fetch.all).toEqual((JSON.parse(text).fetch.all as { into: string }[]).map((row) => row.into !== into ? row : {
      source: "ci-artifact", workflow: "craft-build.yml", run: 456, artifact: `craft-${id}-web`, files, into,
    }));
  }
});
