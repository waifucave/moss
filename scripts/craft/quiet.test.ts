import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { measured, putQuiet } from "./quiet";

const parts = join(import.meta.dir, "../../vendor/craft/quiet");

function checkout(source: string): string {
  const dir = mkdtempSync(join(tmpdir(), "quiet-"));
  mkdirSync(join(dir, "crates/ui-egui/src/panels"), { recursive: true });
  mkdirSync(join(dir, "apps/figcraft-web/src"), { recursive: true });
  writeFileSync(join(dir, "crates/ui-egui/src/panels/a.rs"), source);
  writeFileSync(join(dir, "crates/ui-egui/src/a_tests.rs"), "CornerRadius::same(5)");
  return dir;
}

test("a measure is changed wherever it is named, and counted", () => {
  expect(measured("same(5) same(55) same(5)", [{ from: "same(5)", to: "same(8)" }])).toEqual({ text: "same(8) same(55) same(8)", found: [2] });
});

test("an editor gets the shared files and its measures; its own tests keep theirs", () => {
  const dir = checkout("CornerRadius::same(5) CornerRadius::same(6) row(ui, 32.0, |ui| {})");
  try {
    putQuiet("figcraft", dir, parts);
    expect(readFileSync(join(dir, "crates/ui-egui/src/panels/a.rs"), "utf8")).toBe("CornerRadius::same(8) CornerRadius::same(8) row(ui, 36.0, |ui| {})");
    expect(readFileSync(join(dir, "crates/ui-egui/src/a_tests.rs"), "utf8")).toBe("CornerRadius::same(5)");
    expect(readFileSync(join(dir, "crates/ui-egui/src/moss_quiet.rs"), "utf8")).toContain("pub fn surface");
    expect(readFileSync(join(dir, "apps/figcraft-web/src/moss_quiet_web.rs"), "utf8")).toContain("data-quiet");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a measure the editor no longer has stops the build", () => {
  const dir = checkout("CornerRadius::same(5)");
  try {
    expect(() => putQuiet("figcraft", dir, parts)).toThrow("is nowhere in the editor");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
