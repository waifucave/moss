import { expect, test } from "bun:test";
import art from "../../packages/plugin-sdk/src/ui/icons/icons.json" with { type: "json" };
import shared from "../../vendor/craft/common-icons.json" with { type: "json" };
import panels from "../../vendor/craft/panel-icons.json" with { type: "json" };
import { checkVectorKeys, panelControls, panelNames, panelSource } from "./panel-icons";
import { bindingVersion, connectEnum, connectRegistry, connectText, insertAt, lockedMembers, observed } from "./panel-preview";
import { disclosurePainter, namedPainter } from "./ui-icons";
import { previewFiles } from "./panel-sample";

test("Vector uses a specific MOSS control in each slot of the right-hand icon column", () => {
  const commands = new Map<string, string>([...Object.entries(shared), ...panelControls("vectorcraft")]);
  const rail = panels.vectorcraft.rail;
  expect(rail.map(name => commands.get(name))).toEqual([
    "palette", "colour-wheels", "styles", "brush", "spray-symbol", "gridlines",
    "stroke-style", "gradient-linear", "opacity", "controls", "design", "artboard",
    "free-transform", "objects-left", "combine", "type", "paragraph", "text-cursor",
    "history", "play", "info", "map",
  ]);
  const rust = observed(namedPainter(commands), rail);
  for (const [slot, key] of rail.entries()) expect(rust).toContain(JSON.stringify(key) + " => " + slot + ",");
  expect(() => checkVectorKeys('("not_a_known_tool", b"")', commands)).toThrow("Missing MOSS Vector drawing");
  expect(() => checkVectorKeys('("dc-align", b"")', commands)).toThrow("Expected 294");
});

test("all 23 font group positions have a kit drawing, including seven widget arrows", () => {
  const commands = panelControls("wordcraft");
  const rows = panels.wordcraft.fontRows;
  expect(rows.map(row => row.map(name => commands.get(name)))).toEqual([
    ["chevron-down", "chevron-down", "font-increase", "font-decrease", "change-case", "chevron-down", "clear-format", "phonetic-guide"],
    ["bold", "italic", "underline", "chevron-down", "strikethrough", "sub-text", "super-text", "character-border",
      "enclose-character", "type-effects", "chevron-down", "highlighter", "chevron-down", "text-color", "chevron-down"],
  ]);
  expect(rows.flat().filter(name => name === "dropdown")).toHaveLength(7);
  const keys = [...new Set(rows.flat())];
  for (const rust of [disclosurePainter(), namedPainter(commands)]) {
    const source = observed(rust, keys, "Font");
    expect(source).toContain("MOSS Font ink");
    expect(source).toContain('"dropdown" => 0,');
  }
  expect(disclosurePainter()).toContain('"dropdown" => &[ // chevron-right');
  // 0 points along the line, 1 down (an open row, a picker) and -1 up (a stepper's first arrow).
  expect(disclosurePainter()).toContain("open.clamp(-1.0, 1.0)");
  expect(disclosurePainter()).toContain("if mirrored { -dx }");
});

test("the PDF canvas pairs its own modules even beside the OCR worker", () => {
  const main = ["pdfcraft-web-0a1b.js", "pdfcraft-web-0a1b_bg.wasm"];
  const worker = ["pdfcraft-ocr-worker-1234_loader.js", "pdfcraft-ocr-worker-1234_bg.wasm"];
  expect(previewFiles("pdfcraft", [...worker, ...main])).toEqual({ glue: main[0]!, wasm: main[1]! });
  expect(() => previewFiles("pdfcraft", worker)).toThrow("expected one");
  expect(() => previewFiles("pdfcraft", [...main, "pdfcraft-web-789c_bg.wasm"])).toThrow("expected one");
  expect(() => previewFiles("pdfcraft", [main[0]!, "pdfcraft-web-789c_bg.wasm"])).toThrow("mismatched");
  expect(() => previewFiles("filmcraft", ["filmcraft_web.js"])).toThrow("Missing");
});

test("the optional canvas pictures have source revisions and motion-aware drawing code for every editor", () => {
  for (const id of panelNames) {
    const pin = panels[id];
    expect(pin.commit).toMatch(/^[a-f0-9]{40}$/);
    const controls = panelControls(id);
    const named = ["wordcraft", "pdfcraft", "vectorcraft"].includes(id);
    if ("libsRev" in pin) expect(pin.libsRev).toMatch(/^[a-f0-9]{40}$/);
    expect("libsRev" in pin).toBe(id !== "lightcraft");
    const rust = panelSource(id, controls);
    if (named) expect(rust).toBe(namedPainter(controls));
    expect(rust).toContain(`Stroke::new(${art.stroke.toFixed(4)} * k, ink)`);
    // A gold star, an amber warning and a lit stopwatch keep the colour the editor gives them.
    expect(rust).not.toContain("neutral(");
    expect(rust).not.toContain("from_rgba");
    expect(rust.includes("turn.unwrap_or")).toBe(id === "lightcraft");
    expect(rust.includes("if mirrored")).toBe(named);
    expect(rust.includes("_ => &[]")).toBe(named);
    for (const name of controls.keys())
      expect(rust).toContain(named ? JSON.stringify(name) : "Icon::" + name);
    expect(rust).not.toContain("MOSS panel icon drawn");
    expect(observed(rust).indexOf("MOSS panel icon drawn")).toBeGreaterThan(rust.indexOf("Shape::line"));
  }
});

test("a missing or ambiguous drawing entry point fails the preview", () => {
  expect(() => insertAt("fn a() {} fn a() {}", "fn a()", "a")).toThrow("Expected one");
  expect(() => connectText("")).toThrow("Expected one");
  expect(() => connectRegistry("")).toThrow("Expected one");
  expect(() => connectEnum("deckcraft", "")).toThrow("Expected one");
  expect(() => namedPainter(new Map([["test", "no-such-drawing"]]))).toThrow("Missing MOSS");
  expect(() => namedPainter(new Map([["", "camera"]]))).toThrow("Bad control");
  const registry = connectRegistry("pub(crate) fn paint_layers(&self, painter: &Painter, square: Rect, inks: LayerInks) {\n    other();\n}");
  expect(registry).toContain("if moss_icons::known(name)");
  expect(registry).toContain("ink, self.mirrored");
  expect(registry).toContain("let ink = inks.ink;");
  expect(registry).toContain("other();");
  const newer = connectRegistry("fn paint_in(&self, painter: &Painter, square: Rect, inks: LayerInks, fit: bool) {}\nenum LayerInks {}");
  expect(newer).toContain("LayerInks::Single(ink) | LayerInks::Layered");
});

test("the editor preview redirects just the packages belonging to the selected UI revision", () => {
  const row = (name: string, rev: string) => `[[package]]\nname = "${name}"\nsource = "git+https://github.com/storytold/craft-libs?rev=${rev}#${rev}"\n`;
  const lock = row("craft-ui", "aa") + row("craft-ui-contract", "aa") + row("craft-media", "bb");
  expect([...lockedMembers(lock, "aa")]).toEqual(["craft-ui", "craft-ui-contract"]);
});

test("the picture uses exactly the bindgen version in the editor lock", () => {
  const block = '[[package]]\nname = "wasm-bindgen"\nversion = "0.2.129"\n';
  expect(bindingVersion(block)).toBe("0.2.129");
  expect(() => bindingVersion("")).toThrow("Expected one");
  expect(() => bindingVersion(block + block)).toThrow("Expected one");
});
