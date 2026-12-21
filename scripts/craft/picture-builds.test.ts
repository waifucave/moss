import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseBuildFile } from "../release/plugin-staging";
import { pictureRuns, previewFile } from "./picture-builds";

test("the picture job accepts one build of each known editor", () => {
  expect([...pictureRuns("figcraft=123, gridcraft=456")]).toEqual([["figcraft", 123], ["gridcraft", 456]]);
  for (const input of ["figcraft=0", "wordcraft=123", "gridcraft=1,gridcraft=2", "figcraft=12suffix"])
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
