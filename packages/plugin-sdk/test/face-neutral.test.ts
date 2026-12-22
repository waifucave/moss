// The neutral colour (`ink`): black with light eyes on a light surface, white with the usual dark eyes on a dark one, in every
// mood and material. A custom colour next to white or black is drawn as it, and a name never picks it.
import { expect, test } from "bun:test";
import { contrastRatio } from "../src/catalogs/tokens";
import { faceCss } from "../src/ui/faces";
import { botSVG, COLORS, makeBot, MOODS, NEUTRAL, PALETTE, poseOf, step, toneOf, wake } from "../src/ui/faces/living-bots";
import { MATERIALS, materialSVG, tones } from "../src/ui/faces/materials";

const [name, onLight, onDark] = NEUTRAL;
const hex = (fill: string) => fill.startsWith("#") ? fill
  : "#" + fill.slice(4, -1).split(",").map((v) => Number(v).toString(16).padStart(2, "0")).join("");

test("black with light eyes in light mode, white with the usual dark eyes in dark", () => {
  const bot = makeBot("Juniper", { color: name });
  expect(bot.colorName).toBe("ink");
  expect(toneOf(bot, false)).toEqual({ color: "#141414", eye: COLORS.paper });
  expect(toneOf(bot, true)).toEqual({ color: "#FAFAFA", eye: COLORS.ink });
  expect(contrastRatio(onLight.color, "#FFFFFF")!).toBeGreaterThan(15);
  expect(contrastRatio(onDark.color, "#000000")!).toBeGreaterThan(15);
  expect(faceCss(bot)).toBe("light-dark(#141414, #FAFAFA)");
});

test("the same bot flips with its surface, nothing else about it changes", () => {
  const bot = makeBot("Juniper", { color: name }), life = wake(bot);
  const light = poseOf(bot, life, 44, { dark: false }), dark = poseOf(bot, life, 44, { dark: true });
  expect([light.fill, light.eye]).toEqual([onLight.color, onLight.eye]);
  expect([dark.fill, dark.eye]).toEqual([onDark.color, onDark.eye]);
  expect(dark.eyes).toEqual(light.eyes);
  expect(dark.outline).toEqual(light.outline);
});

test("the eyes read on the body in every mood, awake and asleep, on both surfaces", () => {
  const bot = makeBot("Juniper", { color: name });
  for (const mood of MOODS) for (const [dark, surface] of [[false, "#F7F7F7"], [true, "#1A1A1A"]] as const) {
    const life = wake(bot, mood);
    for (let i = 0; i < 90; i++) step(bot, life, 1 / 30);
    const pose = poseOf(bot, life, 44, { dark, surface });
    expect([mood, dark, contrastRatio(hex(pose.fill), pose.eye)! >= 3]).toEqual([mood, dark, true]);
    expect([mood, dark, contrastRatio(hex(pose.fill), surface)! >= 3]).toEqual([mood, dark, true]);
  }
});

test("every material draws the flipped eyes", () => {
  const bot = makeBot("Juniper", { color: name });
  for (const material of MATERIALS) for (const [dark, tone] of [[false, onLight], [true, onDark]] as const) {
    expect(materialSVG(bot, { life: wake(bot), dark }, material, "n")).toContain(`<g fill="${tone.eye}">`);
  }
  expect(botSVG(bot, {})).toContain(`fill="${onLight.color}"`);
});

test("glass lets the page through, and the eyes still read on it, awake and asleep", () => {
  const bot = makeBot("Juniper", { color: name });
  const channels = (color: string) => [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
  for (const mood of ["idle", "asleep"] as const) for (const [dark, surface] of [[false, "#FFFFFF"], [true, "#121212"]] as const) {
    const life = wake(bot, mood);
    for (let i = 0; i < 90; i++) step(bot, life, 1 / 30);
    const pose = poseOf(bot, life, 44, { dark, surface }), page = channels(surface);
    // The band the eyes lie on: the recipe's clearest.
    const seen = "#" + channels(tones(pose.fill)(0.27)).map((v, i) => Math.round(v * 0.74 + page[i]! * 0.26).toString(16).padStart(2, "0")).join("");
    expect([mood, dark, contrastRatio(seen, pose.eye)! >= 3]).toEqual([mood, dark, true]);
  }
});

test("a colour next to white or black is drawn as the neutral one; the others stay as pinned with dark eyes", () => {
  for (const color of ["#FFFFFF", "#FAFAF8", "#e0e0e0", "#000000", "#141619", "#333333"]) expect(makeBot("Fern", { color }).colorName).toBe("ink");
  for (const color of ["#DFDFDF", "#FFEEAA", "#FFFF00", "#343434", "#000080", "#22765B"]) {
    const bot = makeBot("Fern", { color });
    expect([bot.colorName, bot.color]).toEqual(["custom", color]);
    expect(toneOf(bot, true)).toEqual(toneOf(bot, false));
    expect(poseOf(bot, wake(bot)).eye).toBe(COLORS.ink);
  }
});

test("no name draws it", () => {
  expect(PALETTE.map(([n]) => n as string)).not.toContain("ink");
  for (let i = 0; i < 500; i++) expect(makeBot(`bot ${i}`).colorName).not.toBe("ink");
});
