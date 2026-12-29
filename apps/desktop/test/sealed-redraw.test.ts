// A card's button that hasn't said it shows by its mark (sealed-redraw.ts): which pages have their frame hidden and shown again, and which are left alone.
// The page and its frame are stood in for here; a real Electron does the same in sealed-layout.test.ts.
import { describe, expect, test } from "bun:test";
import { hasRoom, redraw, type RedrawPage } from "../src/main/sealed-redraw";

function page(o: Partial<{ seen: boolean; room: boolean; answers: boolean; found: boolean; seenMeanwhile: boolean }>) {
  const did: string[] = [];
  let seen = o.seen === true;
  const p: RedrawPage = {
    settled: () => seen,
    hasRoom: () => o.room === true,
    lookAgain: async () => { did.push("asked"); if (o.seenMeanwhile === true) seen = true; return o.answers === true; },
    hide: async () => { did.push("hidden"); return o.found !== false; },
  };
  return { p, did };
}

describe("a button page that hasn't said it shows by its mark", () => {
  test("one that said it once is left alone", async () => {
    const { p, did } = page({ seen: true });
    expect([await redraw(p), did]).toEqual(["settled", []]);
  });
  test("one that draws and reads its button showing is not hidden under the person's eyes", async () => {
    const { p, did } = page({ room: true, answers: true });
    expect([await redraw(p), did]).toEqual(["reads itself", ["asked"]]);
  });
  test("one that says it shows while it is asked is not hidden either", async () => {
    const { p, did } = page({ room: true, seenMeanwhile: true });
    expect([await redraw(p), did]).toEqual(["settled", ["asked"]]);
  });
  test("one that never read its frame's room is hidden and shown again at once, without a question", async () => {
    const { p, did } = page({});
    expect([await redraw(p), did]).toEqual(["hidden", ["hidden"]]);
  });
  test("one that knew the room and reads nothing showing now is hidden and shown again, as before", async () => {
    const { p, did } = page({ room: true, answers: false });
    expect([await redraw(p), did]).toEqual(["hidden", ["asked", "hidden"]]);
  });
  test("a frame its embedder no longer has is said so", async () => {
    expect(await redraw(page({ found: false }).p)).toBe("not found");
  });
  test("a report says the page has room only by a part of the button seen", () => {
    expect([{ ratio: 0 }, { ratio: 0.14 }, { ratio: 1 }, { ratio: Number.NaN }, { ratio: "1" }, undefined, null, 3].map(hasRoom)).toEqual([false, true, true, false, false, false, false, false]);
  });
});
