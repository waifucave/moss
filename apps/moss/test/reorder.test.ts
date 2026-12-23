import { describe, expect, test } from "bun:test";
import { edgeScroll, landing, room } from "../src/window/list/reorder";

// Five rows of 60, two of them pinned, a line of 9 between.
const rows = [0, 60, 129, 189, 249].map((top) => ({ top, height: 60 }));
const line = 124.5;
const at = (from: number, centre: number) => landing(rows, from, centre, 2, line).to;

describe("where a dragged bot lands", () => {
  test("in its own group, past the middle of each row it goes by", () => {
    expect(at(2, 159)).toEqual({ pinned: false, index: 0 });
    expect(at(2, 218)).toEqual({ pinned: false, index: 0 });
    expect(at(2, 220)).toEqual({ pinned: false, index: 1 });
    expect(at(2, 900)).toEqual({ pinned: false, index: 2 });
    expect(at(1, 29)).toEqual({ pinned: true, index: 0 });
  });
  test("over the line it changes groups", () => {
    expect(at(3, 126)).toEqual({ pinned: false, index: 0 });
    expect(at(3, 120)).toEqual({ pinned: true, index: 2 });
    expect(at(3, 20)).toEqual({ pinned: true, index: 0 });
    expect(at(0, 120)).toEqual({ pinned: true, index: 1 });
    expect(at(0, 130)).toEqual({ pinned: false, index: 0 });
    expect(at(0, 230)).toEqual({ pinned: false, index: 2 });
  });
  test("with nothing pinned a bot at the top is the first, not pinned", () => {
    const flat = [0, 60, 120].map((top) => ({ top, height: 60 }));
    expect(landing(flat, 2, -20, 0).to).toEqual({ pinned: false, index: 0 });
  });
  test("the others make room, and the list scrolls at its edges only", () => {
    expect([0, 1, 2, 3, 4].map((i) => room(i, 1, 3, 60))).toEqual([0, 0, -60, -60, 0]);
    expect([0, 1, 2, 3, 4].map((i) => room(i, 3, 0, 60))).toEqual([60, 60, 60, 0, 0]);
    expect([edgeScroll(300, 100, 500), edgeScroll(110, 100, 500) < 0, edgeScroll(490, 100, 500) > 0]).toEqual([0, true, true]);
  });
});
