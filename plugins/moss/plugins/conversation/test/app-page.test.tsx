// The page of a connector's tool in the conversation (MCP Apps): its own place, and the larger one it moves to and back from.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { TestLayer, bridgeCalls, emitLayerMessage } from "@waifucave/moss-plugin-sdk/ui/testing";
import { mockRuntime } from "../gallery/mock-runtime";
import { AppPage } from "../client/messages/AppPage";

const runtime = mockRuntime({ cards: {} }, {});
// (Set where it counts even after a file whose own stand-in is still there, and put back as it was found.)
const real = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "getBoundingClientRect");
const at = document.elementFromPoint;
beforeEach(() => {
  document.elementFromPoint = () => null;
  for (const [side, n] of [["clientWidth", 800], ["clientHeight", 600]] as const) Object.defineProperty(document.documentElement, side, { configurable: true, value: n });
  // The document has no layout: the conversation is 800 by 600, the page's own place 640 wide, its larger one what is under the bar.
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (this.classList.contains("cl-conv-page__place")) return new DOMRect(0, 40, 800, 552);
    if (this.classList.contains("cl-conv__stack")) return new DOMRect(0, 460, 800, 140);
    if (this.hasAttribute("data-moss-app-view")) return new DOMRect(80, 100, 640, 160);
    return new DOMRect(0, 0, 800, 600);
  };
});
afterEach(() => { cleanup(); if (real) Object.defineProperty(HTMLElement.prototype, "getBoundingClientRect", real); else Reflect.deleteProperty(HTMLElement.prototype, "getBoundingClientRect"); document.elementFromPoint = at; for (const side of ["clientWidth", "clientHeight"]) Reflect.deleteProperty(document.documentElement, side); });

const settle = () => act(async () => { await Bun.sleep(5); });
const resized = () => act(async () => { window.dispatchEvent(new Event("resize")); await Bun.sleep(5); });
async function shown() {
  const r = render(<TestLayer runtime={runtime}><div className="cl-conv"><div className="cl-conv__viewport" data-list="" style={{ overflowY: "auto", scrollPaddingBottom: "100px" }}><AppPage session="s_1" callId="c1" tool="mcp__charts__plot" /></div></div></TestLayer>);
  await settle();
  const placed = () => bridgeCalls("appView").map((l) => l.args.slice(2));
  const say = async (m: object) => { act(() => emitLayerMessage({ type: "app-view", session: "s_1", callId: "c1", ...m })); await settle(); };
  return { ...r, placed, say, larger: () => r.container.querySelector<HTMLElement>(".cl-conv-page"), button: () => r.container.querySelector<HTMLButtonElement>(".cl-conv-app__bar button") };
}

describe("a page of a connector's tool", () => {
  test("has a way to be shown larger only once it says it can be", async () => {
    const t = await shown();
    expect(t.button()).toBeNull();
    await t.say({ can: true });
    expect(t.button()?.getAttribute("aria-label")).toBe("Show Charts larger");
  });
  test("moves to the larger place with the connector's name over it, and back by its button or Escape, and is never closed for it", async () => {
    const t = await shown();
    await t.say({ can: true });
    fireEvent.click(t.button()!);
    await settle();
    expect(t.larger()?.querySelector(".cl-conv-page__name")?.textContent).toBe("Charts");
    expect(t.placed().at(-1)).toEqual([{ x: 0, y: 40, width: 800, height: 552 }, "larger"]);
    // Its own place stays as it was, so nothing in the conversation moves.
    expect(t.container.querySelectorAll("[data-moss-app-view]").length).toBe(1);
    fireEvent.click(t.larger()!.querySelector("button")!);
    await settle();
    expect(t.larger()).toBeNull();
    expect(t.placed().at(-1)).toEqual([{ x: 80, y: 100, width: 640, height: 160 }]);
    fireEvent.click(t.button()!);
    await settle();
    fireEvent.keyDown(t.larger()!, { key: "Escape" });
    expect(t.larger()).toBeNull();
  });
  test("goes there and back when the page itself asks, as the app passes it on", async () => {
    const t = await shown();
    await t.say({ can: true });
    await t.say({ asks: "larger" });
    expect(t.larger()).not.toBeNull();
    await t.say({ asks: "back" });
    expect(t.larger()).toBeNull();
  });
  test("ends above a card that waits, and has the whole place again once it is answered", async () => {
    const t = await shown();
    await t.say({ can: true });
    await t.say({ asks: "larger" });
    expect(t.larger()!.style.bottom).toBe("0px");
    const card = document.createElement("div");
    card.className = "cl-conv__stack";
    const view = t.container.querySelector(".cl-conv__viewport")!;
    await act(async () => { view.append(card); await Bun.sleep(5); });
    expect(t.larger()!.style.bottom).toBe("140px");
    await act(async () => { card.remove(); await Bun.sleep(5); });
    expect(t.larger()!.style.bottom).toBe("0px");
  });
  test("takes the height it asks for, and no more than what is in sight of the conversation", async () => {
    const t = await shown();
    const height = () => t.container.querySelector<HTMLElement>("[data-moss-app-view]")!.style.height;
    await t.say({ height: 420 });
    expect(height()).toBe("420px");
    // The list is 600 high, and the message field lies over its last 100.
    Object.defineProperty(t.container.querySelector("[data-list]")!, "clientHeight", { value: 600 });
    await t.say({ height: 1100 });
    await resized();
    expect(height()).toBe("476px");
  });
  test("one that can't be shown leaves nothing", async () => {
    const t = await shown();
    await t.say({ unavailable: true });
    expect(t.container.querySelector("[data-moss-app-view]")).toBeNull();
  });
});
