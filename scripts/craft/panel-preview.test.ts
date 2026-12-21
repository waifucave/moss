import { expect, test } from "bun:test";
import panels from "../../vendor/craft/panel-icons.json" with { type: "json" };
import { panelControls, panelNames, panelSource } from "./panel-icons";
import { bindingVersion, connectEnum, connectRegistry, connectText, insertAt, observed } from "./panel-preview";
import { namedPainter } from "./ui-icons";

test("the optional canvas pictures have source revisions and motion-aware drawing code for every editor", () => {
  for (const id of panelNames) {
    const pin = panels[id];
    expect(pin.commit).toMatch(/^[a-f0-9]{40}$/);
    const controls = panelControls(id);
    const named = "libsRev" in pin;
    if (named) expect(pin.libsRev).toMatch(/^[a-f0-9]{40}$/);
    expect(named).toBe(["wordcraft", "pdfcraft", "vectorcraft"].includes(id));
    const rust = named ? namedPainter(controls) : panelSource(id, controls);
    expect(rust).toContain("Stroke::new(1.8750 * k, ink)");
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
  const registry = connectRegistry("if let Some(icon) = SvgIcon::of(tokens, direction, side, id, spec.mirror) {\n    other();\n}");
  expect(registry).toContain("if moss_icons::known(id.name())");
  expect(registry).toContain("color, icon.mirrored");
  expect(registry).toContain("other();");
});

test("the picture uses exactly the bindgen version in the editor lock", () => {
  const block = '[[package]]\nname = "wasm-bindgen"\nversion = "0.2.129"\n';
  expect(bindingVersion(block)).toBe("0.2.129");
  expect(() => bindingVersion("")).toThrow("Expected one");
  expect(() => bindingVersion(block + block)).toThrow("Expected one");
});
