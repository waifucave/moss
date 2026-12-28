import { expect, test } from "bun:test";
import { measureSubjects, subjectBoxes } from "../gallery/subject.mjs";

const card = { sel: ".cl-conv-ask", size: "480 x 295", x: 1102, y: 790, right: 2062, bottom: 1380 };

test("the saved picture fails for an empty question even with a drawn menu beside it", async () => {
  const menu = { sel: ".menu", size: "50 x 50", x: 1120, y: 1400, right: 1220, bottom: 1500 };
  const boxes = [card, menu];
  let reads = 0;
  const results = await measureSubjects({ png: "kept", before: boxes, after: boxes }, async png => {
    expect(png).toBe("kept");
    reads++;
    return {
      width: 3028, height: 1904,
      read(x, y, w, h) {
        const pixels = new Uint8ClampedArray(w * h * 4);
        if (y === card.y) expect([x, y, w, h]).toEqual([1102, 790, 960, 590]);
        else pixels.fill(255, 0, pixels.length / 2);
        return pixels;
      },
    };
  });
  expect(reads).toBe(1);
  expect(results).toEqual([
    { sel: card.sel, error: "draws nothing (0.00% of its 480 x 295 differs from its one colour)" },
    { sel: menu.sel, size: menu.size, percent: "50.00%" },
  ]);
});

test("the 0.4% floor and five-bit colour buckets hold even one pixel below the limit", async () => {
  const box = { ...card, x: 0, y: 0, right: 100, bottom: 100, size: "100 x 100" };
  const measure = (count: number) => measureSubjects({ png: "kept", before: [box], after: [box] }, async () => ({
    width: 100, height: 100,
    read: () => new Uint8ClampedArray(40_000).fill(7).fill(8, 0, count * 4).fill(0, 20_000),
  }));
  expect((await measure(39))[0]?.error).toContain("draws nothing (0.39%");
  expect((await measure(40))[0]?.percent).toBe("0.40%");
});

test("a missing, moving or entirely clipped subject cannot borrow the background's pixels", async () => {
  const missing = { sel: ".gone", error: "is not there" };
  const rows = await measureSubjects({ png: "kept", before: [missing, card, card], after: [missing, { ...card, y: 791 }, card] },
    async () => ({ width: 100, height: 100, read() { throw new Error("no readable subject"); } }));
  expect(rows.map(r => r.error)).toEqual(["is not there", "moved during the picture", "is outside the picture"]);
});

test("clipping half the subject does not halve the required number of drawn pixels", async () => {
  const box = { ...card, x: -50, y: 0, right: 50, bottom: 100, size: "100 x 100" };
  const rows = await measureSubjects({ png: "kept", before: [box], after: [box] }, async () => ({
    width: 100, height: 100,
    read: () => new Uint8ClampedArray(50 * 100 * 4).fill(255, 0, 30 * 4),
  }));
  expect(rows[0]?.error).toContain("draws nothing (0.30%");
});

test("a subject box is relative to the frame, inside its fractional edges", () => {
  const story = document.createElement("section"), frame = document.createElement("div"), subject = document.createElement("div");
  story.dataset.story = "row";
  story.append(frame);
  frame.append(subject);
  subject.className = "question";
  frame.getBoundingClientRect = () => new DOMRect(5, 800, 200, 300);
  subject.getBoundingClientRect = () => new DOMRect(25.25, 830.5, 100, 200);
  const d = devicePixelRatio;
  expect(subjectBoxes(frame, { selectors: [".question", ".absent"], clip: null })).toEqual([
    { sel: ".question", size: "100 x 200", x: Math.ceil(20.25 * d), y: Math.ceil(30.5 * d), right: Math.floor(120.25 * d), bottom: Math.floor(230.5 * d) },
    { sel: ".absent", error: "is not there" },
  ]);
});
