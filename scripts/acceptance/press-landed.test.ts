import { expect, test } from "bun:test";
import { missed, type Landed } from "./press-landed";

const at = { x: 500.4, y: 610 };
const landed = (more: Partial<Landed>): Landed => ({ hit: true, on: "button.skip", target: { top: 594, left: 470, bottom: 626, right: 530 }, clicked: true, ...more });

test("a press that came down on its button says nothing; nor does one the page can't tell of", () => {
  expect([missed("Skip", at, landed({})), missed("Skip", at, null), missed("Skip", at, undefined)]).toEqual([undefined, undefined, undefined]);
});

test("a press that missed says what it came down on, and where the button stood by then", () => {
  expect(missed("Skip", at, landed({ hit: false, on: "div.messages", target: { top: 640, left: 470, bottom: 672, right: 530 } })))
    .toBe("the press on Skip at 500,610 came down on div.messages: by then it stood at 470..530 by 640..672");
  expect(missed("Skip", at, landed({ hit: false, on: "p", target: null }))).toBe("the press on Skip at 500,610 came down on p: it was gone by then");
});
