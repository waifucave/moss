// A surface the person moves: where it stands on each display, the shape it takes clicks in, and an app that fills the display.
import { describe, expect, test } from "bun:test";
import type { OsWindow } from "../src/main/overlap";
import { appFills, checkMask, displayFor, inMask, maskRects, notePlace, placeOn, readPlaces, slideTo, standLine, type Display, type KeptPlaces } from "../src/main/surface-places";

const main: Display = { id: 1, bounds: { x: 0, y: 0, width: 1512, height: 982 }, workArea: { x: 0, y: 33, width: 1512, height: 879 } };
const second: Display = { id: 2, bounds: { x: 1512, y: -200, width: 1920, height: 1080 }, workArea: { x: 1512, y: -200, width: 1920, height: 1040 } };
const size = { width: 300, height: 400 };

describe("where it stands", () => {
  test("before the person moved it, by its manifest's placement, on the free area's lower edge", () => {
    expect(placeOn(main, undefined, size, "bottom-right")).toEqual({ x: 1196, y: 512, width: 300, height: 400 });
    expect(placeOn(main, undefined, size, "bottom-left").x).toBe(16);
  });

  test("where the person left it, on each display its own place and size", () => {
    let kept: KeptPlaces | undefined = notePlace(undefined, main, { x: 100, y: 200, ...size }, 1);
    kept = notePlace(kept, second, { x: 2000, y: 100, width: 600, height: 800 }, 2);
    expect(kept.last).toBe("2");
    expect(displayFor(kept, [main, second], main)).toBe(second);
    expect(placeOn(second, kept.at["2"], size)).toEqual({ x: 2000, y: 100, width: 600, height: 800 });
    expect(placeOn(main, kept.at["1"], size)).toEqual({ x: 100, y: 200, ...size });
  });

  test("its display gone, it stands on the main one; back again, where it was", () => {
    const kept = notePlace(undefined, second, { x: 2000, y: 100, ...size }, 1);
    expect(displayFor(kept, [main], main)).toBe(main);
    expect(displayFor(kept, [main, second], main)).toBe(second);
    // The display moved in the arrangement: the place is its own.
    expect(placeOn({ ...second, bounds: { ...second.bounds, x: -1920 }, workArea: { ...second.workArea, x: -1920 } }, kept.at["2"], size).x).toBe(2000 - 1512 - 1920);
  });

  test("a larger size grows from where it stands, and stays within the display's free area in its own shape", () => {
    const kept = notePlace(undefined, main, { x: 600, y: 400, ...size }, 1).at["1"]!;
    const large = placeOn(main, { ...kept, zoom: 1.5 }, size);
    expect([large.x + large.width / 2, large.y + large.height]).toEqual([750, 800]);
    const most = placeOn(main, { ...kept, zoom: 3 }, size);
    expect(most.height).toBe(879);
    expect(most.width / most.height).toBeCloseTo(0.75, 2);
  });

  test("a place kept off the display is brought back so that its middle is on it", () => {
    const at = placeOn(main, { x: 9000, y: 9000, zoom: 1 }, size);
    expect(at.x + at.width / 2).toBe(1512);
    expect(at.y + at.height / 2).toBe(982);
  });

  test("one that stands on the display's edge: on a taskbar or panel, on a Mac behind the Dock, whatever height it was left at; larger, it grows upward", () => {
    expect([standLine(main, "darwin"), standLine(main, "win32"), standLine(main, "linux")]).toEqual([982, 912, 912]);
    const kept = { x: 600, y: 300, zoom: 1 };
    expect(placeOn(main, kept, size, "bottom-right", 982)).toEqual({ x: 450, y: 582, ...size });
    expect(placeOn(main, { ...kept, zoom: 1.5 }, size, "bottom-right", 982)).toEqual({ x: 375, y: 382, width: 450, height: 600 });
    expect(placeOn(main, undefined, size, "bottom-right", 982)).toEqual({ x: 1196, y: 582, ...size });
    expect(placeOn(main, { ...kept, zoom: 3 }, size, "bottom-right", 982).y).toBe(33);
  });

  test("dragged, it slides along the edge of the display the cursor is on, and no further than its ends", () => {
    expect(slideTo({ x: 200, y: -500 }, size, main, "darwin")).toEqual({ x: 200, y: 582 });
    expect(slideTo({ x: 1900, y: 40 }, size, second, "darwin")).toEqual({ x: 1900, y: 480 });
    expect(slideTo({ x: 1900, y: 40 }, size, second, "win32")).toEqual({ x: 1900, y: 440 });
    expect(slideTo({ x: -900, y: 40 }, size, main, "darwin").x).toBe(-150);
  });

  test("the kept file: anything that isn't a place is left out", () => {
    expect(readPlaces({ "a#b": { last: "1", at: { "1": { x: 5, y: 6, zoom: 9 }, "2": { x: "no" }, "3": null } }, c: 4 })).toEqual({ "a#b": { last: "1", at: { "1": { x: 5, y: 6, zoom: 3 } } } });
    expect(readPlaces("no")).toEqual({});
  });
});

describe("the shape it takes clicks in", () => {
  const mask = { columns: 4, rows: 2, cells: "01100001" };
  test("a point is on it only in a cell where something is drawn", () => {
    const at = (x: number, y: number) => inMask({ x, y }, mask, { width: 400, height: 200 });
    expect([at(150, 50), at(250, 99), at(50, 50), at(350, 50), at(350, 150), at(-1, 50), at(400, 150)]).toEqual([true, true, false, false, true, false, false]);
    expect(maskRects(mask, { width: 400, height: 200 })).toEqual([{ x: 100, y: 0, width: 200, height: 100 }, { x: 300, y: 100, width: 100, height: 100 }]);
  });
  test("anything else than a grid of cells is refused", () => {
    expect(checkMask(mask)).toEqual(mask);
    for (const bad of [null, "1", { columns: 4, rows: 2, cells: "011" }, { columns: 4, rows: 2, cells: "0110000x" }, { columns: 129, rows: 1, cells: "1".repeat(129) }, { columns: 0, rows: 0, cells: "" }]) expect(checkMask(bad)).toBeUndefined();
  });
});

describe("an app that fills the display", () => {
  const win = (w: Partial<OsWindow>): OsWindow => ({ id: 1, x: 0, y: 0, width: 1512, height: 982, layer: 0, alpha: 1, pid: 9, ...w });
  const fills = (w: Partial<OsWindow>, housing = 0) => appFills(main, [win(w)], housing, (pid) => pid === 7);
  test("from edge to edge, or right under the camera housing", () => {
    expect(fills({})).toBe(true);
    expect(fills({ y: 32, height: 950 }, 32)).toBe(true);
  });
  test("a window that fills only the free area, a floating one, another display's and our own don't", () => {
    expect(fills({ y: 33, height: 949 }, 32)).toBe(false);
    expect(fills({ height: 879, y: 33 })).toBe(false);
    expect(fills({ layer: 25 })).toBe(false);
    expect(fills({ x: 1512, width: 1920 })).toBe(false);
    expect(fills({ pid: 7 })).toBe(false);
    expect(fills({ alpha: 0 })).toBe(false);
  });
});
