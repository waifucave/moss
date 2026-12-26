import { expect, test } from "bun:test";
import { besideRow } from "@waifucave/moss-plugin-sdk/choice-menu";
import { menuSpot } from "../client/MenuPlace";

const composer = { left: 400, right: 1060, top: 860, bottom: 946 };
const column = { left: 266, right: 1512, top: 0, bottom: 950 };
const at = (word: { left: number; right: number }, side: "start" | "end", width: number, within = column) =>
  menuSpot({ word: { ...word, top: 916, bottom: 940 }, composer, column: within, width, side, gap: 4 });

test("a menu opens over the word that was pressed, its foot 4 above the row's 28, however low the word's own box is", () => {
  expect(at({ left: 470, right: 540 }, "start", 175)).toEqual({ left: 70, right: 1060 - 1504, bottom: 36, room: 902, onward: true });
  // At the right the menu ends where its word ends, and a row's own menu opens at the right where there is room.
  expect(at({ left: 900, right: 980 }, "end", 280)).toEqual({ left: 300, right: 1060 - 1504, bottom: 36, room: 902, onward: true });
});

test("over a word 28 high it stands where it stands over one 24 high in the same row", () => {
  const spot = (top: number, bottom: number) => menuSpot({ word: { left: 470, right: 540, top, bottom }, composer, column, width: 175, side: "start", gap: 4 });
  expect(spot(914, 942)).toEqual(spot(916, 940));
});

test("a row's own menu opens at the right only where the widest of them fits beside the first, else at the left", () => {
  expect(at({ left: 1100, right: 1182 }, "end", 280).onward).toBe(true);
  expect(at({ left: 1100, right: 1183 }, "end", 280).onward).toBe(false);
});

test("beside a panel it stays in its own column, and a row's own menu opens at the left", () => {
  const narrow = { ...column, right: 1090 };
  expect(at({ left: 900, right: 980 }, "end", 280, narrow)).toMatchObject({ left: 274 - 400, right: 80, onward: false });
  // Too wide for the room at its word: moved in only as far as the column asks.
  expect(at({ left: 900, right: 980 }, "start", 280, narrow)).toMatchObject({ left: 1082 - 280 - 400 });
});

test("a row's own menu stands beside that row, whole in the window", () => {
  const win = { top: 0, bottom: 950 };
  // Hanging: from the row's top down, moved up where the window ends.
  expect(besideRow({ top: 300, bottom: 328 }, 200, win, "below")).toBe(300);
  expect(besideRow({ top: 800, bottom: 828 }, 200, win, "below")).toBe(742);
  // Standing: up from the row's foot.
  expect(besideRow({ top: 820, bottom: 848 }, 200, win, "above")).toBe(648);
  expect(besideRow({ top: 100, bottom: 128 }, 200, win, "above")).toBe(8);
});
