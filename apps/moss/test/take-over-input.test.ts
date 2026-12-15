// The person's mouse, wheel, keys and IME in MOSS's side panel as the tab's own input (the owner's ruling of 2026-12-10): points
// in the tab's pixels, the wheel's sign, key names and the characters a key types, and what counts as taking the tab.
import { describe, expect, test } from "bun:test";
import { imeEvent, keyEvents, mouseEvent, pointInTab, takeOverPort, takes, wheelEvent, type Frame } from "../src/window/panel/takeover";

const frame: Frame = { rect: { left: 100, top: 50, width: 640, height: 400 }, width: 1280, height: 800 };
const none = { shiftKey: false, ctrlKey: false, altKey: false, metaKey: false };

describe("points", () => {
  test("a point on the drawn picture is a point in the tab's pixels, clamped to the tab", () => {
    expect(pointInTab(frame, 420, 250)).toEqual({ x: 640, y: 400 });
    expect(pointInTab(frame, 100, 50)).toEqual({ x: 0, y: 0 });
    expect(pointInTab(frame, 99_999, -5)).toEqual({ x: 1279, y: 0 });
    expect(pointInTab({ ...frame, rect: { ...frame.rect, width: 0 } }, 420, 250)).toBeUndefined();
    expect(pointInTab({ ...frame, width: 0 }, 420, 250)).toBeUndefined();
  });
});

describe("mouse and wheel", () => {
  test("a press names its button and click count; a move and a leave carry neither; modifiers are the four the tab knows", () => {
    expect(mouseEvent(frame, "down", { ...none, shiftKey: true, clientX: 420, clientY: 250, button: 2, detail: 2 })).toEqual({ kind: "mouse", type: "down", x: 640, y: 400, button: "right", clicks: 2, modifiers: ["shift"] });
    expect(mouseEvent(frame, "up", { ...none, clientX: 420, clientY: 250, button: 0, detail: 0 })).toEqual({ kind: "mouse", type: "up", x: 640, y: 400, button: "left", clicks: 1 });
    expect(mouseEvent(frame, "move", { ...none, clientX: 420, clientY: 250, button: 0, detail: 0 })).toEqual({ kind: "mouse", type: "move", x: 640, y: 400 });
    expect(mouseEvent(frame, "leave", { ...none, clientX: 100, clientY: 50, button: 0, detail: 0 })).toEqual({ kind: "mouse", type: "leave", x: 0, y: 0 });
    expect(mouseEvent({ ...frame, rect: { ...frame.rect, height: 0 } }, "down", { ...none, clientX: 1, clientY: 1, button: 0, detail: 1 })).toBeUndefined();
  });

  test("the wheel is the tab's, not the DOM's: down on the page is a negative delta, a line is 40 pixels", () => {
    expect(wheelEvent(frame, { clientX: 420, clientY: 250, deltaX: 0, deltaY: 100, deltaMode: 0 })).toEqual({ kind: "wheel", x: 640, y: 400, dx: 0, dy: -100 });
    expect(wheelEvent(frame, { clientX: 420, clientY: 250, deltaX: 2, deltaY: -3, deltaMode: 1 })).toEqual({ kind: "wheel", x: 640, y: 400, dx: -80, dy: 120 });
  });
});

describe("keys and text", () => {
  test("a printable key going down is a key and its character; a shortcut or a named key is the key alone; up is the key", () => {
    expect(keyEvents("down", { ...none, key: "a" })).toEqual([{ kind: "key", type: "down", key: "a" }, { kind: "key", type: "char", key: "a" }]);
    expect(keyEvents("down", { ...none, shiftKey: true, key: "A" })).toEqual([{ kind: "key", type: "down", key: "A", modifiers: ["shift"] }, { kind: "key", type: "char", key: "A", modifiers: ["shift"] }]);
    expect(keyEvents("down", { ...none, metaKey: true, key: "a" })).toEqual([{ kind: "key", type: "down", key: "a", modifiers: ["meta"] }]);
    expect(keyEvents("down", { ...none, key: "ArrowLeft" })).toEqual([{ kind: "key", type: "down", key: "Left" }]);
    expect(keyEvents("down", { ...none, key: " " })).toEqual([{ kind: "key", type: "down", key: "Space" }, { kind: "key", type: "char", key: " " }]);
    expect(keyEvents("up", { ...none, key: "a" })).toEqual([{ kind: "key", type: "up", key: "a" }]);
  });

  test("while an IME composes nothing goes as keys; what it commits goes as text, capped", () => {
    expect(keyEvents("down", { ...none, key: "a", isComposing: true })).toEqual([]);
    expect(keyEvents("down", { ...none, key: "Process", keyCode: 229 })).toEqual([]);
    expect(imeEvent("日本")).toEqual({ kind: "ime", text: "日本" });
    expect(imeEvent("")).toBeUndefined();
    expect((imeEvent("x".repeat(5000)) as { text: string }).text.length).toBe(1024);
  });
});

describe("what takes the tab", () => {
  test("a press, a key down, a typed character or text take it; a move, a release, a leave, a key up and the wheel do not", () => {
    const at = { x: 1, y: 1 };
    expect([
      takes({ kind: "mouse", type: "down", ...at }), takes({ kind: "key", type: "down", key: "a" }), takes({ kind: "key", type: "char", key: "a" }), takes({ kind: "ime", text: "a" }),
    ]).toEqual([true, true, true, true]);
    expect([
      takes({ kind: "mouse", type: "move", ...at }), takes({ kind: "mouse", type: "up", ...at }), takes({ kind: "mouse", type: "leave", ...at }), takes({ kind: "key", type: "up", key: "a" }), takes({ kind: "wheel", ...at, dx: 0, dy: 1 }),
    ]).toEqual([false, false, false, false, false]);
  });
});

describe("the port", () => {
  test("a bridge without one leaves the screen watch only; one that serves it is used", () => {
    expect(takeOverPort({})).toBeUndefined();
    expect(takeOverPort({ takeOver: {} })).toBeUndefined();
    const port = { tab: async () => undefined, onHeld: () => () => {}, input: () => {}, giveBack: async () => true };
    expect(takeOverPort({ takeOver: port })).toBe(port);
  });
});
