// A real press on a sealed button is never lost in silence (the first-card race of try 11's packaged run): before the
// page is ready to take it, the card says to press again; the page says when it is ready (body[data-ready]); and the
// press then answers. Both card pages: the island's button frame and the app's own fallback card. The page's script runs
// here in happy-dom with an IntersectionObserver stub that reports the button whole and visible.
import { afterAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
GlobalRegistrator.register();
// The document is this file's own: left registered, the next file that registers one fails at its import ("Happy DOM has
// already been globally registered": ui-api, pill-bots and key-dialog on the systems whose file order runs
// this one first).
afterAll(async () => {
  await GlobalRegistrator.unregister();
});
import { FRESH_SETTLE_MS, PRESS_AGAIN_TEXT, buttonPage, ownCardPage } from "../src/main/sealed-pages";

/** `watched`: what each observer the page makes is given, in order. */
function load(html: string, answers: string[], watched: Element[][] = []) {
  const g = globalThis as unknown as Record<string, unknown>;
  const body = /<body[^>]*>([\s\S]*?)<\/body>/.exec(html)?.[1] ?? "";
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? "";
  document.body.innerHTML = body;
  delete document.body.dataset.ready;
  g.IntersectionObserver = class {
    private readonly on: Element[] = [];
    constructor(private cb: (e: unknown[]) => void) { watched.push(this.on); }
    observe(t: Element) { this.on.push(t); this.cb([{ target: t, intersectionRatio: 1, isVisible: true, time: performance.now() }]); }
    unobserve() {}
  };
  for (const b of document.querySelectorAll(".seal-button")) (b as unknown as { getBoundingClientRect: () => unknown }).getBoundingClientRect = () => ({ width: 80, height: 32 });
  g.mossSealed = { visible: () => {}, size: () => {}, answer: async (o: string) => { answers.push(o); return { accepted: true }; } };
  new Function(script)();
  window.dispatchEvent(new Event("DOMContentLoaded"));
  return { win: window, doc: document };
}
const press = (_win: unknown, type: "pointerdown" | "click", el: Element) => {
  const e = new Event(type, { bubbles: true });
  Object.defineProperty(e, "isTrusted", { value: true });
  el.dispatchEvent(e);
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("a press before the page is ready", () => {
  test("the island's button frame: says to press again, then answers once ready", async () => {
    const answers: string[] = [];
    const html = buttonPage({ cardId: "c1", token: "t", option: "approve", label: "Approve", kind: "approve" });
    const { win, doc } = load(html, answers);
    const btn = doc.querySelector(".seal-button")!;
    press(win, "pointerdown", btn);
    expect(answers).toEqual([]);
    expect(doc.querySelector(".state")!.textContent).toBe(PRESS_AGAIN_TEXT);
    expect(doc.body.dataset.ready).toBe("no");
    expect((btn as HTMLElement).dataset.again).toBe("yes");
    await wait(800);
    expect(doc.body.dataset.ready).toBe("yes");
    press(win, "pointerdown", btn);
    // A press is read twice, the second FRESH_SETTLE_MS after it (lane SV): the answer follows that.
    await wait(FRESH_SETTLE_MS + 40);
    expect(answers).toEqual(["approve"]);
    window.dispatchEvent(new Event("pagehide"));
  });
  test("a card's whole page watches each of its answers from the start, and a press reads the one it is on by that watch", async () => {
    const answers: string[] = [], made: Element[][] = [];
    const page = ownCardPage({ cardId: "c1", token: "t", origin: "x", issuedAt: 0, expiresAt: null, options: [{ id: "approve", kind: "approve", label: "Approve" }, { id: "deny", kind: "deny", label: "Deny" }], fields: {} } as never);
    const { win, doc } = load(page, answers, made);
    const kinds = () => made.map((w) => w.map((e) => (e as HTMLElement).dataset.kind));
    expect(kinds()).toEqual([["deny", "approve"]]);
    doc.dispatchEvent(new Event("pointerover"));
    await wait(1_150);
    press(win, "click", doc.querySelector(".seal-button[data-kind=approve]")!);
    await wait(FRESH_SETTLE_MS + 40);
    expect([answers, kinds()]).toEqual([["approve"], [["deny", "approve", "approve", "approve"]]]);
  });
  test("the fallback card: says to press again, then answers once the pointer is in and a second has passed", async () => {
    const answers: string[] = [];
    const html = ownCardPage({ cardId: "c1", token: "t", origin: "x", issuedAt: 0, expiresAt: null, options: [{ id: "approve", kind: "approve", label: "Approve" }, { id: "deny", kind: "deny", label: "Deny" }], fields: {} } as never);
    const { win, doc } = load(html, answers);
    const btn = doc.querySelector(".seal-button[data-kind=approve]")!;
    press(win, "click", btn);
    expect(answers).toEqual([]);
    expect(doc.querySelector(".state")!.textContent).toBe(PRESS_AGAIN_TEXT);
    expect((btn as HTMLElement).dataset.again).toBe("yes");
    expect(btn.getAttribute("title")).toBe(PRESS_AGAIN_TEXT);
    doc.dispatchEvent(new Event("pointerover"));
    await wait(1_150);
    expect(doc.body.dataset.ready).toBe("yes");
    press(win, "click", btn);
    // A press is read twice, the second FRESH_SETTLE_MS after it (lane SV): the answer follows that.
    await wait(FRESH_SETTLE_MS + 40);
    expect(answers).toEqual(["approve"]);
    window.dispatchEvent(new Event("pagehide"));
  });
});

describe("a press at any moment of a fresh page", () => {
  test("20 fresh island button pages, each pressed every 60 ms from load: every press before ready says so, the first after answers, never twice", async () => {
    for (let i = 0; i < 20; i++) {
      const answers: string[] = [];
      const { win, doc } = load(buttonPage({ cardId: `c${i}`, token: "t", option: "approve", label: "Approve", kind: "approve" }), answers);
      const btn = doc.querySelector(".seal-button")!;
      let early = 0;
      for (let t = 0; t < 12 && answers.length === 0; t++) {
        // What the press produced decides the assertion, so no wall-clock gap enters it: a page not ready says so at once (the state
        // text, synchronously) and answers nothing; one that took the press answers once its fresh report comes (a tick in the stub).
        press(win, "pointerdown", btn);
        if (doc.querySelector(".state")!.textContent === PRESS_AGAIN_TEXT) { expect(answers).toEqual([]); early++; }
        else { for (let w = 0; w < 100 && answers.length === 0; w++) await wait(5); expect(answers).toEqual(["approve"]); }
        await wait(60);
      }
      expect(answers).toEqual(["approve"]);
      expect(early).toBeGreaterThan(0);
      window.dispatchEvent(new Event("pagehide"));
    }
  }, 30_000);
});

describe("a page whose window hid and showed again starts its waits over", () => {
  const setVisibility = (state: "hidden" | "visible") => {
    Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  };
  test("the island's button frame: shown again, a press within 300 ms is refused with the hint; after 600 ms it answers", async () => {
    const answers: string[] = [];
    const { win, doc } = load(buttonPage({ cardId: "c1", token: "t", option: "approve", label: "Approve", kind: "approve" }), answers);
    const btn = doc.querySelector(".seal-button")!;
    await wait(800);
    expect(doc.body.dataset.ready).toBe("yes");
    setVisibility("hidden");
    expect(doc.body.dataset.ready).toBe("no");
    setVisibility("visible");
    await wait(300);
    press(win, "pointerdown", btn);
    expect(answers).toEqual([]);
    expect(doc.querySelector(".state")!.textContent).toBe(PRESS_AGAIN_TEXT);
    await wait(500);
    press(win, "pointerdown", btn);
    // A press is read twice, the second FRESH_SETTLE_MS after it (lane SV): the answer follows that.
    await wait(FRESH_SETTLE_MS + 40);
    expect(answers).toEqual(["approve"]);
    window.dispatchEvent(new Event("pagehide"));
  });
  test("the fallback card: shown again, the pointer must come in again and a second pass", async () => {
    const answers: string[] = [];
    const { win, doc } = load(ownCardPage({ cardId: "c1", token: "t", origin: "x", issuedAt: 0, expiresAt: null, options: [{ id: "approve", kind: "approve", label: "Approve" }, { id: "deny", kind: "deny", label: "Deny" }], fields: {} } as never), answers);
    const btn = doc.querySelector(".seal-button[data-kind=approve]")!;
    doc.dispatchEvent(new Event("pointerover"));
    await wait(1_150);
    expect(doc.body.dataset.ready).toBe("yes");
    setVisibility("hidden");
    setVisibility("visible");
    expect(doc.body.dataset.ready).toBe("no");
    press(win, "click", btn);
    expect(answers).toEqual([]);
    doc.dispatchEvent(new Event("pointerover"));
    await wait(1_150);
    press(win, "click", btn);
    // A press is read twice, the second FRESH_SETTLE_MS after it (lane SV): the answer follows that.
    await wait(FRESH_SETTLE_MS + 40);
    expect(answers).toEqual(["approve"]);
  });
});
