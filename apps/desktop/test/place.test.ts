// What a part's place says while the part isn't in it yet (`src/layer/place.ts`): a sentence where there is room for one, nothing in a button's place.
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { afterAll, expect, test } from "bun:test";

GlobalRegistrator.register();
const PREPARING = "This part is being prepared…";
const { sayInPlace, sayPreparing } = await import("../src/layer/place");
afterAll(async () => { await GlobalRegistrator.unregister(); });

const shown = (spot: string) => {
  const root = document.createElement("div"), heights: number[] = [];
  document.body.append(root);
  sayPreparing(root, { spot, tokens: { "color.text.muted": "#777777" } }, (h) => heights.push(h));
  return { text: root.textContent, status: root.querySelector("[role=status]") !== null, colour: root.style.getPropertyValue("--moss-color-text-muted"), told: heights.length };
};

test("a panel, a page, a section of Settings and a spot of a plugin's own say that the part is being prepared, in the colours around it", () => {
  for (const spot of ["panel", "main", "settings.section", "composer", "board.widget"]) expect([spot, shown(spot)]).toEqual([spot, { text: PREPARING, status: true, colour: "#777777", told: 1 }]);
});

test("a button in the message box, a line and a control in a corner show nothing meanwhile, and tell the frame so", () => {
  for (const spot of ["composer.action", "conversation.message.extra", "session.corner", "page.bar", "status"]) expect([spot, shown(spot)]).toEqual([spot, { text: "", status: false, colour: "#777777", told: 1 }]);
});

test("a sentence put in a place that has no room in the window yet tells its height once it has", () => {
  const before = globalThis.ResizeObserver;
  let changed = () => {}, watching = 0;
  globalThis.ResizeObserver = class { constructor(fn: ResizeObserverCallback) { changed = () => fn([], this as unknown as ResizeObserver); } observe() { watching++; } unobserve() {} disconnect() { watching--; } } as unknown as typeof ResizeObserver;
  try {
    const root = document.createElement("div"), heights: number[] = [];
    document.body.append(root);
    sayPreparing(root, { spot: "composer", tokens: {} }, (h) => heights.push(h));
    const line = root.querySelector<HTMLElement>("[role=status]")!, stands = (height: number) => { line.getBoundingClientRect = () => ({ height }) as DOMRect; changed(); };
    stands(31.2);
    stands(31.4);
    stands(46);
    expect(heights).toEqual([0, 32, 46]);
    // The part took its place: nothing more is told for the sentence.
    root.replaceChildren();
    stands(0);
    expect([heights, watching]).toEqual([[0, 32, 46], 0]);
  } finally { globalThis.ResizeObserver = before; }
});

test("what comes next takes the sentence's place", () => {
  const root = document.createElement("div");
  sayPreparing(root, { spot: "panel", tokens: {} }, () => {});
  sayInPlace(root, "This part couldn't start. Its plugin may need an update.", {});
  expect(root.textContent).toBe("This part couldn't start. Its plugin may need an update.");
});
