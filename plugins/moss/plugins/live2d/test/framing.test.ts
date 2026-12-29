import { describe, expect, test } from "bun:test";
import { BUST_HEIGHT, bustFor, drawnBounds, eyesBox, eyesFrom, FACE_HEIGHT, frameFor, readCrop, readFace, type DrawnRuntime, type EyesRuntime } from "../src/ui/framing";

const rt = (boxes: Record<string, { minX: number; minY: number; maxX: number; maxY: number }>, visible: number[], opacity: number[]): DrawnRuntime => ({
  model: { meshes: { ids: Object.keys(boxes) } },
  instance: { drawableVisible: visible, drawableOpacity: opacity },
  drawableBounds: (id) => boxes[id] ?? null,
});

const style = (o: Record<string, string>) => ({ getPropertyValue: (n: string) => o[n] ?? "" });

describe("what is drawn, not the canvas", () => {
  test("the drawn bounds are the union of the shown drawables; a hidden or clear one adds nothing", () => {
    const r = rt(
      { hair: { minX: -2, minY: 1, maxX: 2, maxY: 6 }, body: { minX: -1, minY: -4, maxX: 1, maxY: 1 }, ghost: { minX: -30, minY: -30, maxX: 30, maxY: 30 }, clear: { minX: -40, minY: 0, maxX: 40, maxY: 1 }, flat: { minX: 5, minY: 5, maxX: 5, maxY: 9 } },
      [1, 1, 0, 1, 1], [1, 1, 1, 0, 1],
    );
    expect(drawnBounds(r)).toEqual({ minX: -2, minY: -4, maxX: 2, maxY: 6 });
    expect(drawnBounds(rt({}, [], []))).toBeNull();
  });

  test("a crop is read from the stage's CSS: waist with headroom, a plain bust without any, nothing out of range", () => {
    expect(readCrop(style({ "--moss-avatar-crop": "0.56", "--moss-avatar-headroom": "0.12" }))).toEqual({ show: 0.56, headroom: 0.12 });
    expect(readCrop(style({ "--moss-avatar-crop": "0.56" }))).toEqual({ show: 0.56, headroom: 0.03 });
    expect(readCrop(style({ "--moss-avatar-crop": "0.56", "--moss-avatar-headroom": "0.9" }))).toEqual({ show: 0.56, headroom: 0.03 });
    expect(readCrop(style({}))).toBeUndefined();
    expect(readCrop(style({ "--moss-avatar-crop": "3" }))).toBeUndefined();
  });

  test("the frame shows the asked part of the drawn figure: its top with the headroom, its waist at the bottom, centred", () => {
    // A figure 10 units tall and 4 wide, off-centre in a canvas rectangle that is much taller (margins and hair room).
    const drawn = { minX: 1, minY: -10, maxX: 5, maxY: 0 };
    const canvas = { left: -10, right: 10, bottom: -30, top: 20 };
    const px = { width: 600, height: 700 };
    const v = frameFor(drawn, canvas, { show: 0.5, headroom: 0.1 }, px, 10)!;
    // Shows from 1 above the head to 5 below it: 6 units over 700 px.
    const scale = 700 / 6;
    expect(v.zoom).toBeCloseTo(scale / 10, 6);
    // The figure's centre column (x = 3) is at the canvas's centre; the view's top (y = 1) is the canvas's top edge.
    expect(v.x).toBeCloseTo(3 - 0, 6);
    expect(v.y + (canvas.top + canvas.bottom) / 2 + 700 / scale / 2).toBeCloseTo(1, 6);
  });

  test("a figure too wide for the box is scaled down to its width, keeping the top where it was asked for", () => {
    const drawn = { minX: -10, minY: -10, maxX: 10, maxY: 0 };
    const v = frameFor(drawn, { left: -10, right: 10, bottom: -10, top: 0 }, { show: 0.3, headroom: 0 }, { width: 100, height: 700 }, 1)!;
    expect(v.zoom).toBeCloseTo((100 * 0.98) / 20, 6);
    // The top of the view is the figure's top (y = 0).
    expect(v.y + -5 + 700 / v.zoom / 2).toBeCloseTo(0, 6);
  });

  test("nothing to frame without a size", () => {
    expect(frameFor({ minX: 0, minY: 0, maxX: 0, maxY: 0 }, { left: 0, right: 1, bottom: 0, top: 1 }, { show: 0.5, headroom: 0 }, { width: 10, height: 10 }, 1)).toBeNull();
    expect(frameFor({ minX: 0, minY: 0, maxX: 1, maxY: 1 }, { left: 0, right: 1, bottom: 0, top: 1 }, { show: 0.5, headroom: 0 }, { width: 0, height: 10 }, 1)).toBeNull();
  });
});

describe("the framing fixtures", () => {
  test("a tall figure in a large canvas and a small one in an empty canvas pass the model check, and the committed bust is unchanged", async () => {
    const { placeholderFiles, placeholderMocData } = await import("../src/placeholder/model");
    for (const shape of ["tall", "small"] as const) expect(Object.keys(placeholderFiles(shape)).sort()).toEqual(["alpha.moc3", "alpha.model3.json", "alpha.png"]);
    expect(placeholderMocData("tall").canvas).toMatchObject({ width: 2400, height: 3400 });
    expect(placeholderMocData("tall").artMeshes.ids).toContain("ArtMeshSkirt");
    expect(placeholderMocData("bust").canvas).toMatchObject({ width: 1024, height: 1024 });
  });
});

test("standing: the lowest part shown lies on the box's lower edge, in a wide box and a narrow one", () => {
  const drawn = { minX: -1, maxX: 1, minY: -2, maxY: 2 }, canvas = { left: -2, right: 2, bottom: -2, top: 2 }, crop = { show: 1, headroom: 0.05, foot: true as const };
  for (const px of [{ width: 800, height: 400 }, { width: 100, height: 400 }]) {
    const f = frameFor(drawn, canvas, crop, px, 50)!;
    expect(f.y - px.height / (f.zoom * 50) / 2).toBeCloseTo(-2, 6);
  }
  expect(readCrop(style({ "--moss-avatar-crop": "0.98", "--moss-avatar-headroom": "0.05", "--moss-avatar-anchor": "bottom" }))).toEqual({ show: 0.98, headroom: 0.05, foot: true });
});

describe("head and shoulders", () => {
  /** Two eyes of one moving point each, and hair that no eye moves. */
  const model = (ids: string[]): EyesRuntime & { sets: number } => {
    const values = ids.map(() => 0.8);
    const vertices = [Float32Array.from([-0.1, 0.5]), Float32Array.from([0.1, 0.5]), Float32Array.from([-2, 0, 2, 1])];
    const it = {
      sets: 0,
      instance: {
        parameterValues: values, drawableVertices: vertices, parameterIndex: (id: string) => ids.indexOf(id), setParameter: (i: number, v: number) => { values[i] = v; },
        evaluate: () => { it.sets++; ids.forEach((_, i) => { vertices[i]![1] = 0.4 + 0.1 * values[i]!; }); },
      },
    };
    return it;
  };
  test("where the eyes are is what moves when they shut, and the model is left as it was", () => {
    const m = model(["ParamEyeLOpen", "ParamEyeROpen"]);
    const b = eyesBox(m)!;
    expect([b.minX, b.maxX, b.minY, b.maxY].map((n) => Math.round(n * 100) / 100)).toEqual([-0.1, 0.1, 0.5, 0.5]);
    expect([...(m.instance.parameterValues as number[])]).toEqual([0.8, 0.8]);
    expect(eyesBox(model([]))).toBeNull();
  });
  test("the head fills the box by the eyes, however wide the hair is", () => {
    const eyes = { minX: -0.1, maxX: 0.1, minY: 0.45, maxY: 0.55 }, canvas = { left: -1, right: 1, bottom: -1, top: 1 };
    const f = bustFor(eyes, { minX: -2, maxX: 2, minY: -3, maxY: 5 }, canvas, { width: 112, height: 68 }, 10)!;
    expect(f.zoom * 10 * 0.2 * BUST_HEIGHT).toBeCloseTo(68, 6);
    expect(f.x).toBeCloseTo(0, 6);
    // Its top is over the eyes, and never far above what is drawn.
    expect(f.y + (0.2 * BUST_HEIGHT) / 2).toBeCloseTo(0.82, 6);
    expect(bustFor(eyes, { minX: -2, maxX: 2, minY: -3, maxY: 0.6 }, canvas, { width: 112, height: 68 }, 10)!.y + (0.2 * BUST_HEIGHT) / 2).toBeCloseTo(0.61, 6);
  });
  test("a face for a circle shows less of it, by the eyes or by where its pack says the face is", () => {
    const eyes = { minX: -0.1, maxX: 0.1, minY: 0.5, maxY: 0.5 }, drawn = { minX: -2, maxX: 2, minY: -3, maxY: 1 }, canvas = { left: -1, right: 1, bottom: -1, top: 1 }, px = { width: 160, height: 160 };
    expect(bustFor(eyes, drawn, canvas, px, 10, FACE_HEIGHT)!.zoom).toBeGreaterThan(bustFor(eyes, drawn, canvas, px, 10)!.zoom);
    const said = eyesFrom({ x: 0.5, y: 0.13, width: 0.075 }, drawn);
    expect([said.minX, said.maxX, said.minY].map((n) => Math.round(n * 100) / 100)).toEqual([-0.1, 0.1, 0.5]);
    expect([readFace({ x: 0.5, y: 0.2, width: 0.1 }), readFace({ x: 2, y: 0, width: 1 }), readFace("no"), readFace(undefined)]).toEqual([{ x: 0.5, y: 0.2, width: 0.1 }, undefined, undefined, undefined]);
    expect(readCrop(style({ "--moss-avatar-framing": "face" }))).toEqual({ show: 0.4, headroom: 0.02, bust: true, face: true });
  });
  test("a theme's bust asks for it, and a crop of its own goes before it", () => {
    expect(readCrop(style({ "--moss-avatar-framing": "bust" }))).toEqual({ show: 0.5, headroom: 0.02, bust: true });
    expect(readCrop(style({ "--moss-avatar-framing": "bust", "--moss-avatar-crop": "0.56" }))).toEqual({ show: 0.56, headroom: 0.03 });
    expect(readCrop(style({ "--moss-avatar-framing": "full" }))).toBeUndefined();
  });
});
