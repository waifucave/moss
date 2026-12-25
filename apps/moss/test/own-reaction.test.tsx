// The person's own reaction (window/conversation/MessageMenu.tsx, Reactions) stands on the piece it is of, also when that piece is drawn after it.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, expect, test } from "bun:test";

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });
const { act, render } = await import("@testing-library/react");
const { createElement: h } = await import("react");
const { Reactions } = await import("../src/window/conversation/MessageMenu");

function Row() {
  return h("div", {}, h("div", { className: "words" }), h(Reactions, { message: "m2", all: { "m2/0": "👍" }, onRemove: () => {} }));
}

test("a piece drawn later gets its mark, and one that is written again too", async () => {
  const r = render(h(Row)), words = r.container.querySelector(".words")!;
  const draw = (text: string) => act(async () => { words.innerHTML = `<div class="bubble">${text}</div>`; await new Promise((ok) => setTimeout(ok, 5)); });
  const bubble = () => words.querySelector<HTMLElement>(".bubble")!;
  for (const text of ["Booked", "Booked: the 9:40"]) {
    await draw(text);
    expect([bubble().textContent, bubble().style.marginBottom]).toEqual([text, "16px"]);
  }
  expect(r.getByLabelText("Your reaction: 👍. Take it away")).toBeDefined();
  r.unmount();
});
