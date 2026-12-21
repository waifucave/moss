import { expect, test } from "bun:test";
import art from "../../packages/plugin-sdk/src/ui/icons/icons.json" with { type: "json" };
import panels from "../../vendor/craft/panel-icons.json" with { type: "json" };
import { panelControls, panelNames, panelSource } from "./panel-icons";
import { bindingVersion, connectEnum, connectRegistry, connectText, insertAt, lockedMembers, observed } from "./panel-preview";
import { namedPainter } from "./ui-icons";

test("the optional canvas pictures have source revisions and motion-aware drawing code for every editor", () => {
  for (const id of panelNames) {
    const pin = panels[id];
    expect(pin.commit).toMatch(/^[a-f0-9]{40}$/);
    const controls = panelControls(id);
    const named = ["wordcraft", "pdfcraft", "vectorcraft"].includes(id);
    if ("libsRev" in pin) expect(pin.libsRev).toMatch(/^[a-f0-9]{40}$/);
    expect("libsRev" in pin).toBe(id !== "lightcraft");
    const rust = named ? namedPainter(controls) : panelSource(id, controls);
    expect(rust).toContain(`Stroke::new(${art.stroke.toFixed(4)} * k, ink)`);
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
