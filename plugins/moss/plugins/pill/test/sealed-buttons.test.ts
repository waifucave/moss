import { describe, expect, test } from "bun:test";
import { accessButtons, sealedButtons } from "../src/model/cards";

describe("the pill's sealed buttons", () => {
  test("no two buttons look the same: two plain approves are both labelled, the first option (the primary one) last, the ✕ just before it", () => {
    const options = [{ id: "once", kind: "approve" as const }, { id: "folder", kind: "approve" as const }, { id: "deny", kind: "deny" as const }];
    expect(sealedButtons({ kind: "approval", options })).toEqual([
      { approve: true, option: "folder", look: "label" },
      { approve: false, option: "deny", look: "cross" },
      { approve: true, option: "once", look: "label" },
    ]);
  });
  test("one plain approve stays a check, with an always answer on its own label", () => {
    const options = [{ id: "always", kind: "approve" as const, remember: "always" as const }, { id: "deny", kind: "deny" as const }, { id: "once", kind: "approve" as const }];
    expect(sealedButtons({ kind: "approval", options }).map((b) => b.look)).toEqual(["label", "cross", "check"]);
  });
});

test("a card about an app keeps Always allow in view and the other answers behind More options, each on its own label, in the engine's order", () => {
  const options = [
    { id: "always", kind: "approve" as const }, { id: "session", kind: "approve" as const, more: true as const },
    { id: "once", kind: "approve" as const, more: true as const }, { id: "refuse", kind: "deny" as const, more: true as const },
  ];
  expect(accessButtons({ options })).toEqual({
    shown: [{ approve: true, option: "always", look: "label" }],
    more: [{ approve: true, option: "session", look: "label" }, { approve: true, option: "once", look: "label" }, { approve: false, option: "refuse", look: "label" }],
  });
});
