// The layers drawn over MOSS's scrolling lists (the strip of cards, the top bars): the strip's height is its cards' up to a maximum
// and it shows its own edge, the bars back themselves so nothing under them reads, and the renders carry the scenes that check both.
import { describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Bun shares the first mock's export names across the whole test process.
mock.module("electron", () => ({ app: {}, nativeTheme: {}, dialog: {}, ipcMain: {} }));
const { BAR_PROBE_TOLERANCE, CONVERSATION_FLOOR_PX, SCENES, meanOf } = await import("../src/main/test-runs");

const css = readFileSync(join(import.meta.dir, "..", "src", "window", "window.css"), "utf8");
const rule = (selector: string): string => {
  const at = css.indexOf(`\n${selector} {`);
  return at < 0 ? "" : css.slice(at, css.indexOf("}", at));
};

describe("the strip of cards", () => {
  test("its height comes from its cards up to the whole column above the composer (the conversation gives way), then it scrolls inside itself", () => {
    const r = rule(".strip");
    expect(r).toContain("flex: 0 1 auto");
    expect(r).not.toContain("max-height");
    expect(r).toContain("overflow-y: auto");
  });
  test("while no card is opened the conversation keeps its floor, the same number in the css, the layout code and the scenes' row; the strip is measured on the real layout, not a fixed composer height", () => {
    expect(css).toContain(`.conversation:has(.strip:not([data-opened])) .messages { min-height: ${CONVERSATION_FLOOR_PX}px; }`);
    const code = readFileSync(join(import.meta.dir, "..", "src", "window", "cards", "CardFrame.tsx"), "utf8");
    expect(code).toContain(`CONVERSATION_FLOOR = ${CONVERSATION_FLOOR_PX}`);
    expect(code).toContain("export function measureRoom");
    expect(code).not.toMatch(/\b88\b[^;\n]*composer|composer[^;\n]*\b88\b/);
  });
  test("a long name fades in the space left by the buttons, and the refusal wraps", () => {
    expect(rule(".strip__who strong")).toContain("animation: moss-fade-end");
    expect(rule(".strip__who strong")).toContain("animation-timeline: scroll(self inline)");
    expect(rule(".card__said")).toContain("overflow-wrap: anywhere");
  });
  test("a folded card's press follows Open on the who line (no auto margin sending it to the strip's far edge)", () => {
    const r = rule(".strip__who .strip__open");
    expect(r).not.toContain("margin-left: auto");
  });
  test("its bottom edge is a rule in the line token and a short fade under it, from tokens only", () => {
    const r = rule(".strip");
    expect(r).toContain("border-bottom: 1px solid var(--line)");
    expect(r).toMatch(/box-shadow: [^;]*var\(--ring\)/);
    expect(r).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});

describe("the renders", () => {
  test("carry the strip with one card and with two, and the bar's backing on a conversation and on a page", () => {
    const named = (n: string) => SCENES.filter((s) => s.name === n);
    expect(named("strip")[0]?.run).toContain("iframe[data-card-frame]");
    expect(named("strip-two")[0]?.go).toMatchObject({ bot: "maple" });
    expect(named("strip-two")[0]?.run).toContain(".strip");
    // On a Mac the same cards wait behind the bell, and every one of these scenes reads that instead.
    for (const n of ["strip", "strip-two", "strip-composer", "three-strip-closed", "three-strip-opened", "long-strip", "long-strip-open"]) expect([n, named(n)[0]?.run?.includes(".bell__list")]).toEqual([n, true]);
    expect(named("three-strip-closed")[0]?.cards).toBe("three");
    expect(named("three-strip-opened")[0]?.cards).toBe("three");
    expect(named("long-strip-open")[0]?.cards).toBe("long");
    expect(named("strip-composer")[0]?.run).toContain("length: 6");
    expect(named("strip-composer")[0]?.run).toContain("overlaps the composer");
    expect(named("three-strip-closed")[0]?.run).toContain("under its floor");
    expect(named("bar-backing")[0]?.barProbe).toBe(true);
    expect(named("bar-backing-page")[0]?.go).toMatchObject({ page: "settings" });
  });
  test("the mean of a rectangle reads the picture's pixels, scaled", () => {
    // A 4x2 picture at 2x: the left half (CSS x 0-1) is 200, the right half 100, every channel.
    const bmp = Buffer.alloc(4 * 2 * 4);
    for (let y = 0; y < 2; y++) for (let x = 0; x < 4; x++) bmp.fill(x < 2 ? 200 : 100, (y * 4 + x) * 4, (y * 4 + x) * 4 + 3);
    const image = { toBitmap: () => bmp, getSize: () => ({ width: 4, height: 2 }) };
    expect(meanOf(image, 2, { x: 0, y: 0, w: 1, h: 1 })).toEqual([200, 200, 200]);
    expect(meanOf(image, 2, { x: 1, y: 0, w: 1, h: 1 })).toEqual([100, 100, 100]);
    expect(BAR_PROBE_TOLERANCE).toBeLessThan(32);
  });
});
