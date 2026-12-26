import { describe, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { ACCENT_FLAG, ALL_PANELS, appearanceProblem, commonestOpaque, contrastRatio, firstFillHex, inkLines, weightProblems, blankPicture, shellAppearance, blueHued, boxColours, regionStats, themeFollows, DRAWER_WIDTH, EDITORS, expectedPictures, indexMarkdown, measuresMarkdown, nextWindowWidth, OTHER_PANELS, outsideHosts, panelHere, parseEditors, parseSystem, pictureName, pngSize, selectorsOf, toolBarFit, versionOf, widthReached, type Measure } from "./craft-pictures-lib";

const crcTable = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (b: Uint8Array): number => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

/** An 8-bit RGBA PNG of `w` x `h` whose pixel at (x, y) is `px(x, y)`. */
function png(w: number, h: number, px: (x: number, y: number) => [number, number, number]): Uint8Array {
  const raw = Buffer.alloc((1 + w * 4) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const [r, g, b] = px(x, y); raw.set([r, g, b, 255], y * (1 + w * 4) + 1 + x * 4); }
  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, "latin1");
    out.set(data, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", new Uint8Array())]);
}

describe("the picture names", () => {
  test("<panel>-<width>-<scheme>.png", () => {
    expect(pictureName("documents", "drawer", "light")).toBe("documents-460-light.png");
    expect(pictureName("sheets", "column", "dark")).toBe("sheets-column-dark.png");
    expect(pictureName("files", "column", "light")).toBe("files-column-light.png");
    expect(pictureName("vector", "full", "dark")).toBe("vector-full-dark.png");
  });
  test("a full run makes 54 editor pictures (3 layouts) and 2 of the Files panel, every name once", () => {
    const names = expectedPictures(EDITORS);
    expect(names.length).toBe(56);
    expect(new Set(names).size).toBe(56);
    expect(expectedPictures(EDITORS, false).length).toBe(54);
    expect(expectedPictures(parseEditors("sheets"), false)).toEqual(["sheets-460-light.png", "sheets-460-dark.png", "sheets-column-light.png", "sheets-column-dark.png", "sheets-full-light.png", "sheets-full-dark.png"]);
  });
});

describe("the editors", () => {
  test("nine, each key and each plugin panel once, three plugins", () => {
    expect(EDITORS.length).toBe(9);
    expect(new Set(EDITORS.map((e) => e.key)).size).toBe(9);
    expect(new Set(EDITORS.map((e) => `${e.plugin}#${e.panelKey}`)).size).toBe(9);
    expect(EDITORS.filter((e) => e.plugin === "office").map((e) => e.key)).toEqual(["documents", "sheets", "slides"]);
    expect(EDITORS.filter((e) => e.plugin === "creative").map((e) => e.key)).toEqual(["vector", "pdf", "design", "photos"]);
    expect(EDITORS.filter((e) => e.plugin === "media").map((e) => e.key)).toEqual(["video", "motion"]);
  });
  test("the editors input: empty or all is every editor; a list keeps the order of the table; a wrong word throws", () => {
    expect(parseEditors("").length).toBe(13);
    expect(parseEditors(undefined).length).toBe(13);
    expect(parseEditors("all").length).toBe(13);
    expect(parseEditors("motion, Sheets").map((e) => e.key)).toEqual(["sheets", "motion"]);
    expect(() => parseEditors("sheets,excel")).toThrow(/excel/);
  });
  test("an editor with no release is pictured only when it is named", () => {
    for (const all of ["", "all"]) expect(parseEditors(all).some((e) => e.key === "photo")).toBe(false);
    expect(parseEditors("photo, vector").map((e) => e.key)).toEqual(["vector", "photo"]);
    expect(selectorsOf(parseEditors("photo")[0]!)).toMatchObject({ view: '[data-view="creative#photo"]', root: "[data-creative-panel=photocraft]" });
  });
  test("the selectors follow each plugin's own attributes", () => {
    expect(selectorsOf(EDITORS[1]!)).toEqual({ view: '[data-view="office#sheets"]', root: "[data-office-panel=gridcraft]", stateAttr: "data-office-state", primary: "button.office__primary", name: ".office__name", dirty: "[data-office-dirty]" });
    expect(selectorsOf(EDITORS[6]!).root).toBe("[data-creative-panel=lightcraft]");
    expect(selectorsOf(EDITORS[8]!).stateAttr).toBe("data-media-state");
  });
});

describe("the other panels, the measures and the systems", () => {
  test("four other panels, each key and view once, and Device preview is the macOS one", () => {
    expect(OTHER_PANELS.map((e) => e.key)).toEqual(["mochi", "vscode", "scene", "preview"]);
    expect(new Set(ALL_PANELS.map((e) => e.key)).size).toBe(13);
    expect(new Set(ALL_PANELS.map((e) => selectorsOf(e).view)).size).toBe(13);
    expect(selectorsOf(OTHER_PANELS[1]!).view).toBe('[data-view="vscode#vscode"]');
    expect(OTHER_PANELS.filter((e) => e.system === "darwin").map((e) => e.key)).toEqual(["preview"]);
    expect(panelHere(OTHER_PANELS[3]!, "linux")).toBe(false);
    expect(panelHere(OTHER_PANELS[3]!, "macos")).toBe(true);
    expect(panelHere(EDITORS[0]!, "windows")).toBe(true);
  });
  test("a full run's pictures: 13 panels x 6 and the Files panel's 2", () => {
    expect(expectedPictures(ALL_PANELS).length).toBe(80);
  });
  test("the system input", () => {
    expect(parseSystem(undefined)).toBe("linux");
    expect(parseSystem("")).toBe("linux");
    expect(parseSystem("MacOS")).toBe("macos");
    expect(() => parseSystem("beos")).toThrow(/beos/);
  });
  test("only addresses that left the computer count", () => {
    expect(outsideHosts(["http://127.0.0.1:5000/a.js", "moss-plugin://x/y", "https://github.com/a/b", "https://objects.githubusercontent.com/x", "http://localhost/z", "not a url"])).toEqual(["github.com", "objects.githubusercontent.com"]);
  });
  test("the measures table names each panel's opens, network and asks; a panel that did not open says why", () => {
    const rows: Measure[] = [
      { key: "sheets", panel: "Sheets", plugin: "office", os: "linux", status: "opened", reason: "", firstMs: 41000, firstIncludes: "the engine's download of gridcraft (no press: the panel fetched it itself)", warmMs: 2100, network: "yes", networkWhat: "the engine downloaded gridcraft", asked: "yes", askedWhat: "1 card(s)", theme: { light: 0.9, dark: 0.2, follows: true }, accent: { light: 0.01, dark: 0.02 }, facts: ["26 photos"] },
      { key: "preview", panel: "Device preview", plugin: "preview", os: "linux", status: "did not open", reason: "No simulators | here", firstIncludes: "", network: "no", networkWhat: "", asked: "no", askedWhat: "", facts: [] },
    ];
    const md = measuresMarkdown(rows);
    expect(md).toContain("| Sheets | yes | 41000 | the engine's download of gridcraft (no press: the panel fetched it itself) | 2100 | yes: the engine downloaded gridcraft | yes: 1 card(s) |");
    expect(md).toContain("| Device preview | did not open: No simulators / here |");
  });
});

describe("the panel's look", () => {
  test("lightness and saturated share of a region, in CSS pixels at a scale", () => {
    // left half white, right half pure blue, 2 pixels per CSS pixel
    const p = png(100, 40, (x) => (x < 50 ? [255, 255, 255] : [20, 40, 230]));
    const left = regionStats(p, { x: 0, y: 0, width: 25, height: 20 }, 2);
    const right = regionStats(p, { x: 25, y: 0, width: 25, height: 20 }, 2);
    expect(left.lightness).toBeGreaterThan(0.99);
    expect(left.saturated).toBe(0);
    expect(right.lightness).toBeLessThan(0.25);
    expect(right.saturated).toBe(1);
    expect(regionStats(p, { x: 500, y: 0, width: 5, height: 5 }, 2).pixels).toBe(0);
  });
  test("a skipped rectangle (an editor's code text) is left out of both measures, and nothing around it is", () => {
    const p = png(100, 40, (x) => (x < 50 ? [255, 255, 255] : [20, 40, 230]));
    const whole = { x: 0, y: 0, width: 50, height: 20 };
    expect(regionStats(p, whole, 2).saturated).toBe(0.5);
    const code = regionStats(p, whole, 2, [{ x: 25, y: 0, width: 25, height: 20 }]);
    expect(code.saturated).toBe(0);
    expect(code.pixels).toBe(50 * 40);
    // A skip over only part of the blue leaves the rest of it counted.
    expect(regionStats(p, whole, 2, [{ x: 25, y: 0, width: 25, height: 10 }]).saturated).toBeCloseTo(1 / 3, 5);
  });
  test("light must be clearly lighter than dark", () => {
    expect(themeFollows(0.92, 0.15)).toBe(true);
    expect(themeFollows(0.2, 0.18)).toBe(false);
    expect(themeFollows(0.3, 0.9)).toBe(false);
  });
  test("MOSS's window in a picture is light, dark or neither, and a picture taken for the other appearance fails", () => {
    const p = png(100, 40, (x) => (x < 50 ? [250, 250, 250] : [25, 25, 25]));
    const light = regionStats(p, { x: 0, y: 0, width: 25, height: 20 }, 2).lightness;
    const dark = regionStats(p, { x: 25, y: 0, width: 25, height: 20 }, 2).lightness;
    expect(shellAppearance(light)).toBe("light");
    expect(shellAppearance(dark)).toBe("dark");
    expect(shellAppearance(0.5)).toBe("unclear");
    expect(appearanceProblem("sheets-full-light.png", "light", light)).toBeUndefined();
    expect(appearanceProblem("sheets-full-dark.png", "dark", dark)).toBeUndefined();
    expect(appearanceProblem("sheets-full-light.png", "light", dark)).toContain("sheets-full-light.png: MOSS's window is dark");
    expect(appearanceProblem("sheets-460-dark.png", "dark", light)).toContain("is light");
    expect(appearanceProblem("x.png", "dark", 0.5)).toContain("neither light nor dark");
  });
  test("the drawn weight: four lines of the same strokes, regular, bold, italic and bold italic, are told apart; four regular lines are not", () => {
    // Four 12-pixel-high lines of five strokes each, 20 px apart, at 2 picture pixels per CSS pixel; bold strokes are twice as wide,
    // italic strokes shift right by one pixel every two rows going up.
    const line = (x: number, y: number, top: number, bold: boolean, italic: boolean): boolean => {
      if (y < top || y >= top + 12) return false;
      const shift = italic ? Math.floor((top + 12 - y) / 2) : 0;
      const at = x - 4 - shift;
      return at >= 0 && at < 50 && at % 10 < (bold ? 4 : 2);
    };
    const styles = [[false, false], [true, false], [false, true], [true, true]] as const;
    const drawn = png(80, 90, (x, y) => (styles.some(([b, i], k) => line(x, y, 4 + k * 20, b, i)) ? [0, 0, 0] : [255, 255, 255]));
    const lines = inkLines(drawn, { x: 0, y: 0, width: 40, height: 45 }, 2);
    expect(lines.length).toBe(4);
    expect(weightProblems(lines)).toEqual([]);
    // The same words light on the dark grid measure the same.
    const night = inkLines(png(80, 90, (x, y) => (styles.some(([b, i], k) => line(x, y, 4 + k * 20, b, i)) ? [242, 242, 242] : [25, 25, 25])), { x: 0, y: 0, width: 40, height: 45 }, 2);
    expect(night.length).toBe(4);
    expect(weightProblems(night)).toEqual([]);
    const flat = png(80, 90, (x, y) => (styles.some((_, k) => line(x, y, 4 + k * 20, false, false)) ? [0, 0, 0] : [255, 255, 255]));
    const problems = weightProblems(inkLines(flat, { x: 0, y: 0, width: 40, height: 45 }, 2));
    expect(problems).toHaveLength(4);
    expect(problems[0]).toStartWith("bold is drawn with 1.00x the ink of regular");
    expect(weightProblems(lines.slice(0, 2))[0]).toContain("only 2 line(s)");
  });
  test("an accent is flagged from 4 percent", () => { expect(ACCENT_FLAG).toBe(0.04); });
  test("the measures table carries the theme, the accent and the facts, and flags a panel that does not follow", () => {
    const md = measuresMarkdown([{ key: "vector", panel: "Vector", plugin: "creative", os: "linux", status: "opened", reason: "", firstMs: 1, firstIncludes: "x", warmMs: 2, network: "no", networkWhat: "", asked: "no", askedWhat: "", theme: { light: 0.2, dark: 0.18, follows: false }, accent: { light: 0.1, dark: 0.0 }, facts: ["26 photos"] }]);
    expect(md).toContain("0.20 / 0.18 | NO: light is not clearly lighter than dark; DARK IN LIGHT | 10.0% / 0.0% ACCENT | 26 photos |");
  });
});

describe("the panel's width", () => {
  test("the window moves by what the panel is off by, never under the minimum", () => {
    expect(nextWindowWidth(1440, 700, DRAWER_WIDTH)).toBe(1200);
    expect(nextWindowWidth(1200, 480, DRAWER_WIDTH)).toBe(1180);
    expect(nextWindowWidth(800, 700, DRAWER_WIDTH)).toBe(700);
  });
  test("near enough is a few pixels", () => {
    expect(widthReached(461, DRAWER_WIDTH)).toBe(true);
    expect(widthReached(457, DRAWER_WIDTH)).toBe(true);
    expect(widthReached(470, DRAWER_WIDTH)).toBe(false);
  });
  test("the correction converges in the column layout (the panel is three fifths of the room past the sidebar, the main column holds at 360)", () => {
    const sidebar = 260;
    const panelAt = (w: number) => Math.max(w - sidebar - 360, Math.round(((w - sidebar) * 3) / 5));
    let w = 1440;
    for (let i = 0; i < 6 && !widthReached(panelAt(w), DRAWER_WIDTH); i++) w = nextWindowWidth(w, panelAt(w), DRAWER_WIDTH);
    expect(widthReached(panelAt(w), DRAWER_WIDTH)).toBe(true);
  });
});

describe("a blank picture", () => {
  test("one colour is blank; a window of regions is not", () => {
    expect(blankPicture(png(200, 120, () => [250, 250, 250])).blank).toBe(true);
    const drawn = png(200, 120, (x, y) => (x < 60 ? [30, 30, 40] : y < 20 ? [200, 60, 60] : y < 60 ? [240, 240, 240] : x < 140 ? [60, 120, 200] : [250, 250, 250]));
    expect(blankPicture(drawn).blank).toBe(false);
  });
  test("a near-uniform picture with a speck is still blank", () => {
    expect(blankPicture(png(200, 120, (x, y) => (x === 3 && y === 3 ? [0, 0, 0] : [250, 250, 250]))).blank).toBe(true);
  });
  test("the size comes from the header", () => {
    expect(pngSize(png(31, 17, () => [1, 2, 3]))).toEqual({ width: 31, height: 17 });
    expect(pngSize(new Uint8Array([1, 2, 3]))).toBeUndefined();
  });
});

describe("the version and the index", () => {
  test("the version in a download's title", () => {
    expect(versionOf("WordCraft 0.21.0 (word processor)")).toBe("0.21.0");
    expect(versionOf("no number")).toBe("no number");
  });
  test("the index lists each picture with its editor's version and the problems", () => {
    const md = indexMarkdown({
      when: "2026-12-15T20:00:00Z", ref: "lane/x", windowSize: "1440x900",
      lines: [{ file: "sheets-460-light.png", panel: "sheets", width: "460", scheme: "light", version: "0.20.0", panelWidth: 460, window: "1180x900", size: "1180x900" }],
      editors: [{ key: "sheets", title: "Sheets", version: "0.20.0", source: "MOSS's own gridcraft build (vendor/craft)", note: "ready in 12 s" }],
      problems: [],
    });
    expect(md).toContain("| sheets-460-light.png | sheets | 460 | light | 0.20.0 | 460 | 1180x900 | 1180x900 |");
    expect(md).toContain("| sheets | Sheets | 0.20.0 | MOSS's own gridcraft build (vendor/craft) | ready in 12 s |");
    expect(md.trimEnd().endsWith("none")).toBe(true);
    expect(indexMarkdown({ when: "t", ref: "r", windowSize: "w", lines: [], editors: [], problems: ["x missing"] })).toContain("- x missing");
  });
});

describe("what a box of a picture is drawn in", () => {
  test("its commonest colours, its blue share and the watched colours' shares, inside the box only", () => {
    // Left half MOSS's dark canvas, right half a blue; the box covers the left half and a quarter of the right.
    const pic = png(8, 4, (x) => (x < 4 ? [0x20, 0x20, 0x20] : [0x2f, 0x6f, 0xed]));
    const c = boxColours(pic, { x: 0, y: 0, w: 6, h: 4 }, ["#202020", "#191919"]);
    expect(c.top).toEqual([["#202020", 0.667], ["#2F6FED", 0.333]]);
    expect(c.blue).toBe(0.333);
    expect(c.watched).toEqual({ "#202020": 0.667, "#191919": 0 });
    expect([blueHued(0x2f, 0x6f, 0xed), blueHued(0x20, 0x20, 0x20), blueHued(0xc9, 0x3c, 0x3c)]).toEqual([true, false, false]);
  });
});

describe("Design's new-text evidence", () => {
  test("the contrast ratio is WCAG's, either order", () => {
    expect(contrastRatio("#000000", "#FFFFFF")).toBe(21);
    expect(contrastRatio("#FFFFFF", "#000000")).toBe(21);
    expect(contrastRatio("#1A1B1E", "#1A1B1E")).toBe(1);
    expect(contrastRatio("#000000", "#1A1B1E")).toBeLessThan(1.3);
  });
  test("a node's first fill, from a hex string or 0..1 channels", () => {
    expect(firstFillHex(`{"fills":[{"type":"SOLID","color":"#1e1e1eff"}]}`)).toBe("#1E1E1E");
    expect(firstFillHex(`{"fills":[{"type":"SOLID","color":{"r":1,"g":0.5,"b":0,"a":1}}]}`)).toBe("#FF8000");
    expect(firstFillHex(`{"fills":[]}`)).toBeUndefined();
  });
  test("the commonest opaque colour of a picture", () => {
    expect(commonestOpaque(png(4, 4, (x) => (x < 3 ? [10, 20, 30] : [200, 200, 200])))).toBe("#0A141E");
  });
});

describe("Design's bottom tool bar fits its panel", () => {
  // A panel 200 x 150 on the page's grey; the pill 46 tall with its bottom 62 above the panel's, a border, its controls in the middle row.
  const look = (pillRight: number, lastControl: [number, number]) => (x: number, y: number): [number, number, number] => {
    if (y < 42 || y >= 88 || x < 10 || x > pillRight) return [0xf5, 0xf5, 0xf5];
    if (x === 10 || x === pillRight || y === 42 || y === 87) return [0xdd, 0xdd, 0xdd];
    if (y >= 50 && y < 80 && ((x >= 20 && x < 52) || (x >= lastControl[0] && x < lastControl[1]))) return [0x33, 0x33, 0x33];
    return [0xff, 0xff, 0xff];
  };
  const bar = (pillRight: number, lastControl: [number, number]) => png(200, 150, look(pillRight, lastControl));
  const panel = { x: 0, y: 0, w: 200, h: 150 };
  test("a bar whose controls end before its padding fits", () => {
    const f = toolBarFit(bar(189, [140, 172]), panel, 1);
    expect(f.fits).toBe(true);
    expect(f.fill).toBe("#FFFFFF");
    expect(f.right).toBe(194);
    expect(f.clear).toBe(17);
  });
  test("a control running on under the bar's right edge (cut off there) fails", () => {
    const f = toolBarFit(bar(189, [160, 189]), panel, 1);
    expect(f.fits).toBe(false);
    expect(f.clear).toBe(0);
    expect(f.why).toContain("cut off");
  });
  test("a bar running on to the panel's right edge fails", () => {
    const f = toolBarFit(bar(205, [140, 160]), panel, 1);
    expect(f.fits).toBe(false);
    expect(f.why).toContain("panel's right edge");
  });
  test("read at twice the pixels per CSS px", () => {
    const one = look(189, [140, 172]);
    const big = png(400, 300, (x, y) => one(Math.floor(x / 2), Math.floor(y / 2)));
    const f = toolBarFit(big, { x: 0, y: 0, w: 400, h: 300 }, 2);
    expect(f.fits).toBe(true);
    expect(f.right).toBe(194);
  });
});
