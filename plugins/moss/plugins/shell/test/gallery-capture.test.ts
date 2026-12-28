import { expect, test } from "bun:test";
import { captureAt, documentBox, documentShot, edgeDifference, edgeFailure } from "../gallery/capture.mjs";
import { subjectBoxes } from "../gallery/subject.mjs";

const band = { what: "the 4 px over a card's border" };

test("one bad pixel in a waiting card strip fails, even in the last channel of the last row", async () => {
  const check = async (delta: number) => {
    const max = await edgeDifference(["normal", "ground"], async image => {
      const data = new Uint8ClampedArray(960 * 8 * 4);
      if (image === "normal") data[data.length - 2] = delta;
      return { data, width: 960, height: 8 };
    });
    return edgeFailure(band, max);
  };
  expect(await check(24)).toBeUndefined();
  expect(await check(25)).toContain("differs from its ground by 25 of 255 (at most 24)");
  expect(edgeFailure({ what: "bar", limit: 20 }, 21)).toContain("at most 20");
  await expect(edgeDifference(["normal", "ground"], async image => ({
    width: image === "normal" ? 2 : 1, height: 1, data: new Uint8ClampedArray(8),
  }))).rejects.toThrow("Mismatched edge strips");
});

test("a strip that moves during capture fails on that one picture; a stale position fails before taking one", async () => {
  let y = 52, shots = 0;
  const read = async () => ({ y });
  const take = async () => { shots++; y++; return "pixels"; };
  await expect(captureAt("card", read, take)).rejects.toThrow("card moved during capture");
  await expect(captureAt("card", read, take, { y: 52 })).rejects.toThrow("card moved before capture");
  expect(shots).toBe(1);
});

test("a strip above the viewport stays at its document position as the shared gallery scrolls", async () => {
  const row = document.createElement("div");
  const story = document.createElement("section"), frame = document.createElement("div");
  story.dataset.story = "row";
  story.append(frame);
  row.className = "strip";
  frame.append(row);
  const original = Object.getOwnPropertyDescriptor(globalThis, "scrollY");
  let offset = 1200;
  Object.defineProperty(globalThis, "scrollY", { configurable: true, get: () => offset });
  try {
    row.getBoundingClientRect = () => new DOMRect(8, 820 - offset, 480, 4);
    frame.getBoundingClientRect = () => new DOMRect(5, 800 - offset, 1024, 700);
    const windowClip = documentBox(frame);
    const boxes = () => subjectBoxes(frame, { selectors: [".strip"], clip: windowClip });
    const first = boxes();
    expect(first[0]).toMatchObject({ x: 3 * devicePixelRatio, y: 20 * devicePixelRatio });
    const read = async () => documentBox(row);
    const png = Buffer.alloc(24);
    png.writeUInt32BE(960, 16);
    png.writeUInt32BE(8, 20);
    const shot = await captureAt("card", read, clip => documentShot({
      async screenshot(options) {
        expect(options.fullPage).toBe(true);
        expect(options.clip).toEqual({ x: 8, y: 820, width: 480, height: 4 });
        offset += 400;
        return png;
      },
    }, clip));
    expect(shot).toBe(png);
    expect(boxes()).toEqual(first);
    png.writeUInt32BE(7, 20);
    await expect(documentShot({ screenshot: async () => png }, await read())).rejects.toThrow("incomplete document clip");
    png.writeUInt32BE(480, 16);
    png.writeUInt32BE(4, 20);
    expect(await documentShot({ screenshot: async () => png }, await read(), { scale: "css" })).toBe(png);
  } finally {
    if (original) Object.defineProperty(globalThis, "scrollY", original);
    else Reflect.deleteProperty(globalThis, "scrollY");
  }
});
