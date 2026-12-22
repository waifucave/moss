import { expect, test } from "bun:test";
import { COLORS, makeBot, PALETTE, poseOf, step, toneOf, wake } from "../src/ui/faces/living-bots.js";

function luminance(fill: string) {
  const rgb = fill.startsWith("#")
    ? [1, 3, 5].map(i => parseInt(fill.slice(i, i + 2), 16))
    : fill.slice(4, -1).split(",").map(Number);
  const linear = rgb.map(v => v / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!;
}

test("sleeping bodies contrast with the dark surface and their closed eyes", () => {
  for (const color of [...PALETTE.map(([name]) => name), "ink", "#000000", "#141619", "#2A0040"]) {
    const bot = makeBot("Onyx", { color });
    const life = wake(bot, "asleep");
    expect(poseOf(bot, life, 44, { dark: true }).fill).toBe(toneOf(bot, true).color);
    for (let i = 0; i < 90; i++) step(bot, life, 1 / 30);
    for (const surface of ["#000000", "#1a1a1a", "#20254A"]) {
      const pose = poseOf(bot, life, 44, { dark: true, surface });
      expect(pose.eyes.length).toBe(2);
      for (const background of [COLORS.ink, surface]) {
        expect((luminance(pose.fill) + 0.05) / (luminance(background) + 0.05)).toBeGreaterThanOrEqual(3);
      }
    }
  }
});

test("Onyx keeps its lime body and both eyes across a reduced-motion theme switch", () => {
  const bot = makeBot("Onyx");
  const life = wake(bot, "asleep");
  for (let i = 0; i < 90; i++) step(bot, life, 1 / 30, true);
  const light = poseOf(bot, life, 44, { dark: false });
  const dark = poseOf(bot, life, 44, { dark: true });
  expect(light.fill).toBe("rgb(199,221,137)");
  expect(dark.fill).toBe("rgb(146,180,61)");
  expect(dark.eyes).toEqual(light.eyes);
  expect(dark.outline).toEqual(light.outline);
});
