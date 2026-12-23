// The input that keeps an editor drawing while a question of MOSS's waits (vendor/craft/nudge.ts, Video's and Motion's too): it never
// moves the pointer of a person who is holding it down.
import { expect, test } from "bun:test";
import { PointerNudge } from "../../../vendor/craft/nudge";
import { sleep } from "./library-world";

const world = () => {
  const canvas = document.createElement("canvas");
  const strip = document.createElement("div");
  document.body.append(canvas, strip);
  const got: { type: string; x: number; y: number; buttons: number }[] = [];
  for (const type of ["pointermove", "mousemove"]) canvas.addEventListener(type, (e) => { const m = e as MouseEvent; got.push({ type, x: m.clientX, y: m.clientY, buttons: m.buttons }); });
  const person = (type: string, x: number, y: number, buttons: number, to: Element = canvas, relatedTarget: Element | null = strip) => to.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x, clientY: y, buttons, pointerType: "mouse", pointerId: 1, relatedTarget }));
  const nudge = new PointerNudge(document, () => canvas, 5);
  /** What the editor hears while a question waits a moment. */
  const waiting = async () => {
    got.length = 0;
    nudge.draw();
    await sleep(60);
    nudge.rest();
    const heard = [...got];
    await sleep(30);
    expect(got).toHaveLength(heard.length);
    expect(new Set(heard.map((e) => e.type))).toEqual(new Set(["pointermove", "mousemove"]));
    return heard;
  };
  return { canvas, strip, person, waiting };
};
const at = (x: number, y: number, buttons: number) => (e: { x: number; y: number; buttons: number }) => e.x === x && e.y === y && e.buttons === buttons;

test("a person who holds the button down and pauses keeps their place, on the canvas and beyond it", async () => {
  const w = world();
  w.person("pointermove", 480, 340, 0);
  w.person("pointerdown", 480, 340, 1);
  w.person("pointermove", 530, 355, 1);
  expect((await w.waiting()).every(at(530, 355, 1))).toBe(true);
  w.person("pointermove", 700, 20, 1, w.strip);
  expect((await w.waiting()).every(at(700, 20, 1))).toBe(true);
  w.person("pointerup", 540, 350, 0);
  expect((await w.waiting()).every(at(540, 350, 0))).toBe(true);
});

test("a pointer that isn't over the editor lends it nothing: the editor hears of one of its own, with no button", async () => {
  const w = world();
  const own = (heard: { x: number; y: number; buttons: number }[]) => heard.every((e) => e.x >= 120 && e.x < 129 && e.y >= 120 && e.y < 127 && e.buttons === 0);
  expect(own(await w.waiting())).toBe(true);
  w.person("pointermove", 300, 200, 0);
  w.person("pointermove", 300, 10, 0, w.strip);
  expect(own(await w.waiting())).toBe(true);
  w.person("pointerdown", 300, 10, 1, w.strip);
  expect(own(await w.waiting())).toBe(true);
  w.person("pointerup", 300, 10, 0, w.strip);
  w.person("pointermove", 300, 200, 0);
  w.person("pointerout", 0, 200, 0, w.canvas, null);
  expect(own(await w.waiting())).toBe(true);
});
