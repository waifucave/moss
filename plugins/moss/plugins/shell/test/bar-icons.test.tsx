// Every bundled plugin's panel button in the title bar shows the plugin's own picture, never the stock glyph: read from the real manifests
// (`gallery/bundled-icons.ts`), so a plugin added later with no icon, a missing file or a path the shell refuses fails here.
import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, render, waitFor } from "@testing-library/react";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { bundledPanels } from "../gallery/bundled-icons";
import { OwnPanelToggles } from "../client/OwnPanelToggles";
import { parseCss } from "./css";
import { panelIconUrl, SAFE_ASSET, setOwnRoom } from "../client/own-bar";
import type { OwnPanel } from "../client/panel-types";

afterEach(() => { cleanup(); setOwnRoom(undefined); });

const panels = bundledPanels();

describe("a bundled plugin's bar button", () => {
  test("the bundled plugins that add panels are found (a guard on the reading itself)", () => {
    const names = new Set(panels.map((p) => p.pluginId));
    for (const id of ["office", "creative", "media", "mochi-maker", "preview", "scene", "vscode", "moss/screen-view", "moss/character"]) expect([id, names.has(id)]).toEqual([id, true]);
  });

  test("every panel declares an icon, a file inside its plugin's folder, in a form the shell draws", () => {
    for (const p of panels) {
      const id = `${p.pluginId}#${p.key}`;
      expect([id, p.icon !== undefined]).toEqual([id, true]);
      const url = panelIconUrl(p.pluginId, p.icon);
      expect([id, url !== undefined && SAFE_ASSET.test(url)]).toEqual([id, true]);
      const file = join(p.folder, p.icon!);
      expect([id, existsSync(file)]).toEqual([id, true]);
      expect([id, realpathSync(file).startsWith(realpathSync(p.folder))]).toEqual([id, true]);
      expect([id, readFileSync(file, "utf8").trimStart().startsWith("<svg")]).toEqual([id, true]);
    }
  });

  test("the bar draws each plugin's own picture, and no button falls back to the stock glyph", () => {
    const own: OwnPanel[] = panels.map((p) => ({ id: `${p.pluginId}#${p.key}`, title: p.title, pluginId: p.pluginId, pluginName: p.pluginName, ...(panelIconUrl(p.pluginId, p.icon) !== undefined ? { icon: panelIconUrl(p.pluginId, p.icon)! } : {}) }));
    setOwnRoom(1000 * 32);
    // The test DOM errors every image; the page's pictures load, so the probe gets one that does.
    const RealImage = globalThis.Image;
    globalThis.Image = class { onerror: (() => void) | null = null; set src(_v: string) { /* loads */ } } as unknown as typeof Image;
    const { container } = render(<OwnPanelToggles own={own} open={[]} onToggle={() => undefined} />);
    globalThis.Image = RealImage;
    const buttons = [...container.querySelectorAll<HTMLElement>(".cl-panel-toggles--own > button.cl-panel-toggle, .cl-panel-toggles--own > .cl-panel-toggles__menu-wrap > button.cl-panel-toggle")];
    expect(buttons.length).toBe(new Set(panels.map((p) => p.pluginId)).size);
    for (const b of buttons) {
      const label = b.getAttribute("aria-label");
      expect([label, b.querySelector(".cl-panel-toggle__image[data-own-icon]") !== null]).toEqual([label, true]);
    }
  });

  test("a drawn icon stays inside its button: a fixed 18 px box, in the flow, that takes no press", () => {
    const css = readFileSync(join(import.meta.dir, "../client/styles.css"), "utf8");
    const decl = (sel: string) => Object.fromEntries(parseCss(css).filter((r) => r.prelude === sel).flatMap((r) => r.declarations.map((d) => [d.property, d.value] as const)));
    const glyph = decl(".cl-panel-toggle__image");
    expect([glyph.width, glyph.height, glyph["pointer-events"], glyph.position]).toEqual(["18px", "18px", "none", undefined]);
    expect(glyph.overflow).toBe("hidden");
    const button = decl(".cl-panel-toggle");
    expect([button.width, button.height]).toEqual(["28px", "28px"]);
    expect(18).toBeLessThanOrEqual(28);
  });

  test("an icon whose file fails to load shows the stock glyph, not an empty or solid square", async () => {
    const RealImage = globalThis.Image;
    class FailingImage { onerror: (() => void) | null = null; set src(_v: string) { setTimeout(() => this.onerror?.(), 0); } }
    globalThis.Image = FailingImage as unknown as typeof Image;
    try {
      setOwnRoom(1000 * 32);
      const own: OwnPanel[] = [{ id: "office#gone", title: "Gone", pluginId: "office", pluginName: "Office", icon: "/_t/office/assets/does-not-exist.svg" }];
      const { container } = render(<OwnPanelToggles own={own} open={[]} onToggle={() => undefined} />);
      await waitFor(() => expect(container.querySelector(".cl-panel-toggles--own button svg")).not.toBeNull());
      expect(container.querySelector(".cl-panel-toggle__image")).toBeNull();
    } finally {
      globalThis.Image = RealImage;
    }
  });

  test("a plugin's picture is a file of its own folder: a remote address, a path out of it, a script or a document is no picture", () => {
    expect(panelIconUrl("office", "assets/sheets.svg")).toBe("/_t/office/assets/sheets.svg");
    expect(panelIconUrl("moss/character", "assets/panel.svg")).toBe("/_t/moss%2Fcharacter/assets/panel.svg");
    for (const bad of ["https://example.test/a.svg", "//example.test/a.svg", "../a.svg", "assets/../../a.svg", "/etc/a.svg", "assets/a.html", "assets/a.js", "javascript:alert(1)", "assets\\a.svg", 5, undefined]) expect([bad, panelIconUrl("office", bad)]).toEqual([bad, undefined]);
    expect(SAFE_ASSET.test("/_t/office/../x.svg")).toBe(false);
    expect(SAFE_ASSET.test("/_t/office/a.html")).toBe(false);
    expect(SAFE_ASSET.test("https://example.test/a.svg")).toBe(false);
  });
});
