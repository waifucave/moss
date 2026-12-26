// A link in a message, under the right button (window/conversation/MessageMenu.tsx): what can be done with the link, not with the message.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, afterEach, expect, test } from "bun:test";

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });
const { cleanup, fireEvent, render } = await import("@testing-library/react");
const { createElement: h } = await import("react");
const { MessageMenu } = await import("../src/window/conversation/MessageMenu");
const { knownSite } = await import("../src/window/conversation/knownSites");
afterEach(cleanup);

const LINK = "https://github.com/example/coast-walks";
function draw(link?: string) {
  const opened: string[] = [], piece = document.createElement("div");
  (window as unknown as { moss: unknown }).moss = { openLink: async (url: string) => { opened.push(url); return true; } };
  HTMLElement.prototype.showPopover ??= () => {};
  piece.className = "bubble"; piece.textContent = `See ${LINK}`; document.body.append(piece);
  const props = { held: { message: "m1", key: "m1/0", words: "See it", mine: false, piece, ...(link !== undefined ? { link } : {}) }, bot: "luna", onReact: () => {}, onReply: () => {}, onClose: () => {} };
  const r = render(h(MessageMenu, props as never));
  return { opened, items: [...r.baseElement.querySelectorAll("[role=menuitem]")].map((e) => e.textContent), r };
}

test("a link: its address, to open or to copy; a message: to copy", () => {
  const { r, items, opened } = draw(LINK);
  expect([r.baseElement.querySelector(".held__menu > p")?.textContent, items]).toEqual(["github.com/example/coast-walks", ["Open in browser", "Copy link"]]);
  fireEvent.click(r.getByText("Open in browser"));
  expect(opened).toEqual([LINK]);
  cleanup();
  expect(draw().items).toEqual(["Copy"]);
});

test("a GitHub commit goes by its repository and its first seven letters", () => {
  const sha = "0123456789abcdef0123456789abcdef01234567";
  expect([`${LINK}/commit/${sha}`, `${LINK}/pull/7/commits/${sha}`, `${LINK}/pull/7`, `${LINK}/commit/main`].map((a) => knownSite(a)?.name)).toEqual(["coast-walks\u00A00123456", "coast-walks\u00A00123456", "coast-walks\u00A0#7", "coast-walks"]);
});

test("while a message is held, Edited under it is gone too, as the menu stands there", () => {
  const row = document.createElement("div"), piece = document.createElement("div"), edited = document.createElement("small");
  row.dataset.message = "m1"; piece.className = "bubble"; piece.textContent = "Both are now"; edited.className = "bubble-edited"; row.append(piece, edited); document.body.append(row);
  (window as unknown as { moss: unknown }).moss = {};
  const r = render(h(MessageMenu, { held: { message: "m1", key: "m1/0", words: "Both are now", mine: false, piece }, bot: "luna", onReact: () => {}, onReply: () => {}, onClose: () => {} } as never));
  expect([piece, edited].map((e) => e.style.visibility)).toEqual(["hidden", "hidden"]);
  r.unmount();
  expect([piece, edited].map((e) => e.style.visibility)).toEqual(["", ""]);
});
