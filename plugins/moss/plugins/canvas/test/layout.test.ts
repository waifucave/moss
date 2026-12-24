import { describe, expect, test } from "bun:test";
import { SAMPLE_SESSION_SCENE, sceneAt } from "@waifucave/moss-plugin-sdk/ui/testing";
import type { BlockType } from "../client/model";
import { buildModel } from "../client/model";
import { COL_W, EMPTY_LAYOUT, fitOpenCard, GROUP_COLS, GROUP_ROWS, nearestFree, OPEN_GROW, openRoom, overlaps, place, rectOf, settle, slotRect, type Layout, type LayoutBlock, type Point } from "../client/layout";
import { BACKENDS } from "../gallery/fixtures";

/** A small seeded PRNG (mulberry32), so a failing sequence can be replayed by its seed. */
function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("the layout is stable", () => {
  test("generated sequences: adding, ending, subagents and drags never move a block already placed, and nothing new lands on another", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const rnd = prng(seed);
      let layout: Layout = EMPTY_LAYOUT;
      const blocks = new Map<string, LayoutBlock>();
      const ended = new Set<string>();
      const moved: Record<string, Point> = {};
      const types = new Map<string, BlockType>();
      let n = 0;
      for (let step = 0; step < 60; step++) {
        const r = rnd();
        const live = [...blocks.values()].filter((b) => !ended.has(b.id));
        if (r < 0.35 || live.length === 0) {
          const type: BlockType = rnd() < 0.15 ? "bot" : "main";
          const b = { id: `b${++n}`, type, startedAt: step };
          blocks.set(b.id, b);
          types.set(b.id, type);
        } else if (r < 0.7) {
          const parent = live[Math.floor(rnd() * live.length)]!;
          const type: BlockType = rnd() < 0.5 ? "sub" : "main";
          const b = { id: `b${++n}`, type, parent: parent.id, startedAt: step };
          blocks.set(b.id, b);
          types.set(b.id, type);
        } else if (r < 0.85) {
          ended.add(live[Math.floor(rnd() * live.length)]!.id);
        } else {
          const b = live[Math.floor(rnd() * live.length)]!;
          moved[b.id] = { x: Math.round(rnd() * 2_000), y: Math.round(rnd() * 1_500) };
        }
        // The canvas places what it shows: ended blocks fold away (their slots stay reserved).
        const before = layout;
        const shown = [...blocks.values()].filter((b) => !ended.has(b.id));
        layout = place(before, shown, moved, types);
        for (const [id, slot] of Object.entries(before.slots)) expect([seed, step, id, layout.slots[id]]).toEqual([seed, step, id, slot]);
        const fresh = Object.keys(layout.slots).filter((id) => before.slots[id] === undefined);
        const cells = Object.values(layout.slots).map((s) => `${s.col}:${s.row}`);
        expect([seed, step, new Set(cells).size]).toEqual([seed, step, cells.length]);
        for (const id of fresh) {
          const mine = slotRect(layout.slots[id]!, types.get(id)!);
          for (const other of Object.keys(layout.slots)) {
            if (other === id) continue;
            const theirs = rectOf(layout, other, types.get(other)!, moved)!;
            if (overlaps(mine, theirs)) throw new Error(`seed ${seed} step ${step}: ${id} was placed on ${other}`);
          }
        }
      }
    }
  });

  test("children go to their parent's right, at or below its row; a bot's sessions to the bot's right", () => {
    const looks = new Map(BACKENDS.map((b) => [b.id, b]));
    const model = buildModel(sceneAt(SAMPLE_SESSION_SCENE, 20_000).sessions, looks);
    const layout = place(EMPTY_LAYOUT, model.blocks);
    for (const b of model.blocks) {
      if (b.parent === undefined) continue;
      expect([b.id, layout.slots[b.id]!.col]).toEqual([b.id, layout.slots[b.parent]!.col + 1]);
      expect(layout.slots[b.id]!.row).toBeGreaterThanOrEqual(layout.slots[b.parent]!.row);
    }
  });

  test("the sample scene played as it happens: each block keeps the slot it got when it appeared", () => {
    const looks = new Map(BACKENDS.map((b) => [b.id, b]));
    let live = EMPTY_LAYOUT;
    const first: Record<string, unknown> = {};
    for (const step of SAMPLE_SESSION_SCENE) {
      live = place(live, buildModel(sceneAt(SAMPLE_SESSION_SCENE, step.at).sessions, looks).blocks);
      for (const [id, slot] of Object.entries(live.slots)) first[id] ??= slot;
    }
    expect(live.slots).toEqual(first as Layout["slots"]);
    expect(Object.keys(live.slots).length).toBe(6);
  });

  test("thirty sessions the person started wrap into groups side by side, not one column thirty tall", () => {
    const roots: LayoutBlock[] = Array.from({ length: 30 }, (_, i) => ({ id: `r${i}`, type: "main", startedAt: i }));
    const layout = place(EMPTY_LAYOUT, roots);
    const rows = Object.values(layout.slots).map((s) => s.row);
    expect(Math.max(...rows)).toBe(GROUP_ROWS - 1);
    expect(new Set(Object.values(layout.slots).map((s) => s.col))).toEqual(new Set([0, 1, 2, 3].map((g) => g * GROUP_COLS)));
    expect(slotRect(layout.slots.r29!, "main").x).toBe(48 + 3 * GROUP_COLS * COL_W);
  });
});

const SIZE_MAIN_W = 252;
describe("an open block's card fits the room that is free", () => {
  const B = (slot: { col: number; row: number }, type: BlockType = "main") => slotRect(slot, type);
  const NATURAL = 205;
  /** The card's box once fitted: its top moves up by `shift`, its height is `maxH`; its width is the open width. */
  const cardBox = (closed: ReturnType<typeof B>, type: BlockType, room: ReturnType<typeof openRoom>) => {
    const f = fitOpenCard(NATURAL, closed.h, room);
    return { x: closed.x, y: closed.y - f.shift, w: closed.w + OPEN_GROW[type], h: f.maxH, ...f };
  };

  test("with the slot below free the card grows down; it never reaches another block's head", () => {
    const me = B({ col: 0, row: 0 });
    const others = [B({ col: 0, row: 3 }), B({ col: 1, row: 0 })];
    const room = openRoom(me, me.w + OPEN_GROW.main, others);
    const box = cardBox(me, "main", room);
    expect(box.shift).toBe(0);
    expect(box.h).toBe(NATURAL);
    for (const o of others) expect(overlaps(box, o)).toBe(false);
  });

  test("with the block below close and the room above free the card rises over its own gap, and still covers no head", () => {
    const me = B({ col: 0, row: 1 });
    const above = B({ col: 0, row: 0 });
    const below = B({ col: 0, row: 2 });
    const room = openRoom(me, me.w + OPEN_GROW.main, [above, below]);
    const box = cardBox(me, "main", room);
    expect(box.shift).toBeGreaterThan(0);
    expect(overlaps(box, below)).toBe(false);
    expect(overlaps(box, above)).toBe(false);
  });

  test("with both neighbours near, the card is capped to what fits (its last line scrolls) and covers no head; the head and the composer are never squeezed out", () => {
    const me = B({ col: 0, row: 1 });
    const above = B({ col: 0, row: 0 });
    const below = B({ col: 0, row: 2 });
    const room = openRoom(me, me.w + OPEN_GROW.main, [above, below]);
    // A card that needs more than the room: capped, and still clear of both.
    const f = fitOpenCard(500, me.h, room);
    const box = { x: me.x, y: me.y - f.shift, w: me.w + OPEN_GROW.main, h: f.maxH };
    expect(f.maxH).toBeLessThan(500);
    expect(f.maxH).toBeGreaterThanOrEqual(me.h);
    expect(overlaps(box, above)).toBe(false);
    expect(overlaps(box, below)).toBe(false);
  });

  test("a block in another column is no neighbour; with nothing around, the card is as tall as it wants", () => {
    const me = B({ col: 0, row: 0 });
    const far = B({ col: 2, row: 0 });
    expect(openRoom(me, me.w + OPEN_GROW.main, [far])).toEqual({ down: Infinity, up: Infinity, grow: OPEN_GROW.main });
    expect(fitOpenCard(NATURAL, me.h, { down: Infinity, up: Infinity })).toEqual({ shift: 0, maxH: NATURAL });
  });

  test("an open block's wider card does not reach its right-hand neighbour's head: on the real grid the next column is far enough, and a block the person put close beside it cuts the widening", () => {
    // The grid: every block of each type, with the next column's block at the same height.
    for (const type of ["main", "sub", "bot"] as const) {
      const me = slotRect({ col: 0, row: 0 }, type);
      const right = slotRect({ col: 1, row: 0 }, "main");
      const room = openRoom(me, me.w + OPEN_GROW[type], [right]);
      expect(room.grow).toBe(OPEN_GROW[type]);
      const card = { x: me.x, y: me.y, w: me.w + room.grow, h: 205 };
      expect(overlaps(card, right)).toBe(false);
    }
    // And the slot spacing itself: the open width and a gap fit inside one column.
    expect(SIZE_MAIN_W + OPEN_GROW.main + 12).toBeLessThanOrEqual(COL_W);
    // A dragged block right beside it, at the same height, 30 px off its right edge: the card widens only to the free part.
    const me = slotRect({ col: 0, row: 0 }, "main");
    const near = { x: me.x + me.w + 30, y: me.y, w: 252, h: 86 };
    const room = openRoom(me, me.w + OPEN_GROW.main, [near]);
    expect(room.grow).toBe(30 - 12);
    expect(overlaps({ x: me.x, y: me.y, w: me.w + room.grow, h: 205 }, near)).toBe(false);
    // A side neighbour is not "above" and takes no room away above or below.
    expect(room.up).toBe(Infinity);
    expect(room.down).toBe(Infinity);
  });

  test("opening a block moves no other block: the layout's slots are the same with or without anything open (the room is read, never written)", () => {
    const blocks: LayoutBlock[] = [{ id: "a", type: "main", startedAt: 1 }, { id: "b", type: "main", startedAt: 2 }, { id: "c", type: "bot", startedAt: 3 }];
    const placed = place(EMPTY_LAYOUT, blocks);
    const rects = blocks.map((b) => rectOf(placed, b.id, b.type, {})!);
    const before = JSON.stringify(rects);
    // What opening does: it reads the others' boxes for its room.
    openRoom(rects[0]!, rects[0]!.w + OPEN_GROW.main, rects.slice(1));
    expect(place(placed, blocks)).toBe(placed);
    expect(JSON.stringify(blocks.map((b) => rectOf(placed, b.id, b.type, {})!))).toBe(before);
  });
});

describe("no block rests on another", () => {
  test("generated drops: the place found is clear of every other block; a free one is kept as it is", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const rnd = prng(seed);
      const others: { x: number; y: number; w: number; h: number }[] = [];
      for (let i = 0; i < 25; i++) {
        const want = { x: Math.round(rnd() * 900), y: Math.round(rnd() * 700), ...(rnd() < 0.3 ? { w: 176, h: 64 } : { w: 252, h: 86 }) };
        const at = nearestFree(want, others);
        const got = { ...want, ...at };
        for (const o of others) expect([seed, i, overlaps(got, o)]).toEqual([seed, i, false]);
        if (!others.some((o) => overlaps(want, o))) expect([seed, i, at]).toEqual([seed, i, { x: want.x, y: want.y }]);
        others.push(got);
      }
    }
  });

  test("only blocks the person placed give way, the others keep their slots", () => {
    const rects = new Map([["a", { x: 48, y: 48, w: 252, h: 86 }], ["b", { x: 60, y: 60, w: 252, h: 86 }], ["c", { x: 700, y: 60, w: 252, h: 86 }]]);
    const settled = settle(rects, new Set(["b", "c"]));
    expect(settled.get("a")).toEqual(rects.get("a")!);
    expect(settled.get("c")).toEqual(rects.get("c")!);
    expect(overlaps(settled.get("b")!, settled.get("a")!, 12)).toBe(false);
  });
});
