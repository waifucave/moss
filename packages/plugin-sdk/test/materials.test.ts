import { expect, test } from "bun:test";
import { makeBot, PALETTE, wake } from "../src/ui/faces/living-bots";
import { glowStops, renderFace } from "../src/ui/faces/materials";

function draw(material?: "flat" | "glow") {
  const calls: unknown[] = [];
  const ctx = new Proxy({}, {
    get: (_, key) => (...args: unknown[]) => {
      calls.push([key, ...args]);
      if (key === "createRadialGradient") return { addColorStop: (at: number, color: string) => calls.push([at, color]) };
    },
  }) as CanvasRenderingContext2D;
  const bot = makeBot("Pip", { color: "gold", shape: "pill" });
  renderFace(ctx, bot, wake(bot, "idle"), { size: 44 }, material);
  return calls;
}

test("a bot without a material draws flat", () => {
  expect(draw()).toEqual(draw("flat"));
  expect(JSON.stringify(draw())).not.toContain("createRadialGradient");
});

test("gold glow uses the icon's gradient and stops", () => {
  const calls = draw("glow");
  const i = calls.findIndex((c) => (c as unknown[])[0] === "createRadialGradient");
  expect(calls.slice(i, i + 4)).toEqual([
    ["createRadialGradient", 0.57, 0.38, 0, 0.57, 0.38, 0.61],
    [0, "#DF8210"], [0.58, "#F6A217"], [1, "#FFCF55"],
  ]);
});

test("the palette keeps its dominant channel and gets a lighter rim", () => {
  const channels = (color: string) => color.slice(1).match(/../g)!.map((c) => parseInt(c, 16));
  const peak = (rgb: number[]) => rgb.indexOf(Math.max(...rgb));
  for (const [, color] of PALETTE) {
    const [core, middle, rim] = glowStops(color);
    expect(middle).toBe(color);
    expect(peak(channels(core))).toBe(peak(channels(color)));
    expect(peak(channels(rim))).toBe(peak(channels(color)));
    expect(Math.max(...channels(rim))).toBeGreaterThan(Math.max(...channels(color)));
  }
});
