import { expect, test } from "bun:test";
import { makeBot, PALETTE, wake } from "../src/ui/faces/living-bots";
import { glowStops, materialSVG, renderFace, type Material } from "../src/ui/faces/materials";

function draw(material?: Material) {
  const calls: unknown[] = [];
  const ctx = new Proxy({}, {
    get: (_, key) => (...args: unknown[]) => {
      calls.push([key, ...args]);
      if (key === "createRadialGradient" || key === "createLinearGradient") return { addColorStop: (at: number, color: string) => calls.push([at, color]) };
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

test("the finishes keep the kit's eye paths and clip the rim or crease to the body", () => {
  const calls = (material: Material) => draw(material) as unknown[][];
  const eyes = (ops: unknown[][]) => {
    const paths = ops.flatMap(([op], i) => op === "beginPath" ? [i] : []);
    return ops.slice(paths.at(-2));
  };
  const bot = makeBot("Pip", { color: "mint", shape: "dome" });
  for (const material of ["clay", "glass", "fold"] as const) {
    const ops = calls(material);
    expect(eyes(ops)).toEqual(eyes(calls("glow")));
    expect(ops.filter(c => String(c[0]).endsWith("Gradient"))).toHaveLength(material === "fold" ? 0 : 1);
    const clip = ops.findIndex(c => c[0] === "clip");
    expect(clip).toBeGreaterThan(0);
    expect(ops.findIndex(c => c[0] === (material === "fold" ? "moveTo" : "stroke"))).toBeGreaterThan(clip);
    const svg = materialSVG(bot, { life: wake(bot, "thinking") }, material, "test");
    expect(svg).toContain('clip-path="url(#test-clip)"');
    expect(svg.includes("Gradient")).toBe(material !== "fold");
  }
});
