import { expect, test } from "bun:test";
import { afterPress, captureAt, documentBox, documentShot, edgeDifference, edgeFailure, placeBarFrame, sealedBoxes, viewportClip } from "../gallery/capture.mjs";
import { subjectBoxes } from "../gallery/subject.mjs";

const band = { what: "the 4 px over a card's border" };

test("the press waits for the dismiss control to settle before the only picture; continued movement fails", async () => {
  const story = document.createElement("section"), frame = document.createElement("div"), pill = document.createElement("div");
  story.dataset.story = "row";
  pill.className = "pill";
  story.append(frame);
  frame.append(pill);
  let samples = 0;
  pill.getBoundingClientRect = () => new DOMRect(10, 20, ++samples < 3 ? 100 : 128, 28);
  await afterPress(frame, [".pill"]);
  expect(samples).toBe(5);
  pill.getBoundingClientRect = () => new DOMRect(10, 20, ++samples, 28);
  await expect(afterPress(frame, [".pill"])).rejects.toThrow("did not settle");
  await expect(afterPress(frame, [".missing"])).rejects.toThrow("Missing subject");
});

test("the dedicated preview centres the whole window once, leaving the bar and card in place inside it", async () => {
  const frame = document.createElement("section"), bar = document.createElement("div"), card = document.createElement("div");
  frame.className = "g-frame";
  frame.append(bar, card);
  let width = 759;
  bar.getBoundingClientRect = () => new DOMRect(334, 194 + (parseFloat(frame.style.top) || 0), width, 45);
  bar.scrollIntoView = () => { throw new Error("the outer page must not scroll"); };
  card.scrollTop = 73;
  placeBarFrame(bar);
  const first = documentBox(bar);
  expect(first.y).toBe(Math.round((innerHeight - 45) / 2));
  expect([bar.style.top, card.scrollTop]).toEqual(["", 73]);
  placeBarFrame(bar);
  expect(documentBox(bar)).toEqual(first);
  await expect(captureAt("bar", async () => documentBox(bar), async () => { width--; })).rejects.toThrow("moved during capture");
});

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
  const scroll = Object.getOwnPropertyDescriptor(globalThis, "scrollTo");
  let offset = 1200;
  Object.defineProperty(globalThis, "scrollY", { configurable: true, get: () => offset });
  let placements = 0;
  Object.defineProperty(globalThis, "scrollTo", { configurable: true, value: ({ top }: ScrollToOptions) => {
    placements++;
    offset = Math.round(top ?? 0);
  } });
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
    const evaluate = (fn: typeof viewportClip, input: Parameters<typeof viewportClip>[0]) => fn(input);
    const shot = await captureAt("card", read, clip => documentShot({
      evaluate,
      async screenshot(options) {
        expect(options.fullPage).toBeUndefined();
        expect(options.clip).toEqual({ x: 8, y: 820 - offset, width: 480, height: 4 });
        expect(options.clip.y).toBeGreaterThanOrEqual(0);
        return png;
      },
    }, clip));
    expect(shot).toBe(png);
    expect(placements).toBe(1);
    expect(boxes()).toEqual(first);
    await expect(documentShot({ evaluate, screenshot: async () => { offset++; return png; } }, await read())).rejects.toThrow("viewport moved during capture");
    expect(placements).toBe(1);
    png.writeUInt32BE(7, 20);
    await expect(documentShot({ evaluate, screenshot: async () => png }, await read())).rejects.toThrow("incomplete document clip");
    png.writeUInt32BE(480, 16);
    png.writeUInt32BE(4, 20);
    expect(await documentShot({ evaluate, screenshot: async () => png }, await read(), { scale: "css" })).toBe(png);
  } finally {
    if (scroll) Object.defineProperty(globalThis, "scrollTo", scroll);
    else Reflect.deleteProperty(globalThis, "scrollTo");
    if (original) Object.defineProperty(globalThis, "scrollY", original);
    else Reflect.deleteProperty(globalThis, "scrollY");
  }
});

test("folded fields have no scroll coordinate; moving a button or unfolding still fails the shared picture", async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "scrollY");
  let offset = 17446, top = 18120, folded = true;
  const button = document.createElement("iframe"), field = document.createElement("iframe");
  button.dataset.mossSealed = "button:allow";
  field.dataset.mossSealed = "field:command";
  button.getBoundingClientRect = () => new DOMRect(10, top - offset, 90, 32);
  button.getClientRects = () => [button.getBoundingClientRect()] as unknown as DOMRectList;
  field.getBoundingClientRect = () => folded ? new DOMRect() : new DOMRect(10, top - offset - 40, 100, 40);
  field.getClientRects = () => (folded ? [] : [field.getBoundingClientRect()]) as unknown as DOMRectList;
  Object.defineProperty(globalThis, "scrollY", { configurable: true, get: () => offset });
  try {
    const read = async () => sealedBoxes([button, field]);
    expect(await captureAt("buttons", read, async () => { offset = 48175; return "pixels"; })).toBe("pixels");
    await expect(captureAt("buttons", read, async () => { top++; })).rejects.toThrow("moved during capture");
    await expect(captureAt("buttons", read, async () => { folded = false; })).rejects.toThrow("moved during capture");
  } finally {
    if (original) Object.defineProperty(globalThis, "scrollY", original);
    else Reflect.deleteProperty(globalThis, "scrollY");
  }
});
