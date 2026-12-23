import { expect, test } from "bun:test";
import { COLORS, eyeOf, makeBot, poseOf, SHAPES, wake } from "../src/ui/faces/living-bots.js";

test("names and their saved seeds still draw the pre-capsule poses", () => {
  // Captured at 52f7544d40, rounded to a thousandth of a drawing unit.
  for (const [name, expected] of [["MOSS", 1684606157], ["Nova", 1119609388], ["Scout", 4223019575], ["Bot0", 1314653655]] as const) {
    const bot = makeBot(name);
    for (const b of [bot, makeBot("Renamed", { seed: bot.hash })]) {
      const { eye, ...pose } = poseOf(b, wake(b));
      expect(eye).toBe(COLORS.ink);
      const drawing = JSON.stringify(pose, (_, v) => typeof v === "number" ? Math.round(v * 1000) : v);
      expect(Bun.hash.crc32(drawing)).toBe(expected);
    }
  }
});

test("icon proportions, straight sides, turns and bowed bars", () => {
  for (const shape of SHAPES) {
    const b = makeBot("MOSS", { shape, eyes: "capsule" });
    const s = { ...wake(b), yaw: 0, pitch: -0.15 };
    const left = eyeOf(b, s, -1)!, right = eyeOf(b, s, 1)!;
    expect(left.hy / left.hx).toBeCloseTo(2, 1);
    expect(right.hx / left.hx).toBeCloseTo(0.9);
    if (shape === "ball") expect((right.x - left.x) / (2 * left.hx)).toBeCloseTo(2.1, 1);
    const eye = poseOf(b, s).eyes[0]!;
    expect(eye[0]).toBe(eye.at(-2));
    expect(eye[1]! - eye.at(-1)!).toBeGreaterThan(left.hx);
    expect(eyeOf(b, { ...s, yaw: -0.7 }, -1)!.hx).toBeLessThan(left.hx);
    for (const [close, smile, dim] of [[1, 0, 0], [0, 1, 0], [1, 0, 1]] as const) {
      const bar = poseOf(b, { ...s, close, smile, dim }).eyes[0]!;
      const middle = (bar[25]! + bar[73]!) / 2;
      expect(bar[25]! - bar[73]!).toBeLessThan(left.hx);
      expect(Math.sign(middle - left.y)).toBe(dim - smile);
    }
  }
});
