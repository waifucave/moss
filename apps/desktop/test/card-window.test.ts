// The app's own card window between its page's load and its first sight (card-window.ts), over the real net (fallback-net.ts): the window and the clock are
// stood in for. What Electron does with a window on its way out is in sealed-layout.test.ts, in a real one.
import { describe, expect, test } from "bun:test";
import type { BrowserWindow } from "electron";
import { readThenShow } from "../src/main/card-window";
import { FallbackNet } from "../src/main/fallback-net";
import { fallbackOnVisibility } from "../src/main/shortcuts";

/** A window as Electron's is: closing it takes a while, and until it is over it says that it isn't destroyed. */
class Win {
  state: "open" | "closing" | "closed" = "open";
  shown = false;
  height = 280;
  answer!: (height: unknown) => void;
  readonly contents = { gone: false, isDestroyed() { return this.gone; }, executeJavaScript: () => new Promise<unknown>((r) => { this.answer = r; }) };
  isDestroyed(): boolean { return this.state === "closed"; }
  get webContents(): unknown { return this.contents; }
  close(): void { if (this.state === "open") this.state = "closing"; }
}

function world() {
  const timers = new Map<object, () => void>(), made: Win[] = [];
  let ended: Promise<boolean> = Promise.resolve(false);
  const net: FallbackNet<Win> = new FallbackNet<Win>({
    delayMs: 2_000,
    schedule: (fn) => { const h = { unref() { /* fake */ } }; timers.set(h, fn); return h as never; },
    unschedule: (h) => { timers.delete(h as never); },
    closeWindow: (w) => w.close(), isAlive: (w) => !w.isDestroyed(),
    show: (id) => {
      const win = new Win();
      made.push(win);
      net.get(id)!.win = win;
      ended = readThenShow(win as unknown as BrowserWindow, { ours: () => net.get(id)?.win === win, fit: (h) => { win.height = h; }, show: () => { win.shown = true; } });
    },
  });
  const pass = () => { for (const [h, fn] of [...timers]) { timers.delete(h); fn(); } };
  /** What index.ts does with a button page's report. */
  const says = (visible: boolean) => {
    const step = fallbackOnVisibility({ visible, bothVisible: visible, fallbackOpen: net.isOpen("card") });
    if (step === "disarm") net.disarm("card"); else if (step === "arm") net.armIfNone("card");
  };
  return { net, made, pass, says, ended: () => ended };
}

describe("a card window on its way to its first sight", () => {
  test("a card that waits is made as tall as its page and shown", async () => {
    const w = world();
    w.net.arm("card"); w.pass();
    w.made[0]!.answer(230.4);
    expect(await w.ended()).toBe(true);
    expect([w.made[0]!.shown, w.made[0]!.height]).toEqual([true, 231]);
  });
  test("one put away while its page is asked is left alone, whatever the page still answers", async () => {
    for (const answer of [230, undefined]) {
      const w = world();
      w.net.arm("card"); w.pass();
      w.says(true); // its buttons are in sight in the window again
      expect(w.made[0]!.state).toBe("closing");
      w.made[0]!.answer(answer);
      expect(await w.ended()).toBe(false);
      expect([w.made[0]!.shown, w.made[0]!.height]).toEqual([false, 280]);
    }
  });
  test("and once its buttons are out of sight again, the card comes in a window of its own again", async () => {
    const w = world();
    w.net.arm("card"); w.pass();
    w.says(true);
    w.says(false); // before the first window is quite gone
    w.pass();
    expect(w.made).toHaveLength(2);
    w.made[0]!.answer(230); w.made[0]!.state = "closed";
    w.made[1]!.answer(230);
    expect(await w.ended()).toBe(true);
    expect(w.made.map((x) => x.shown)).toEqual([false, true]);
  });
  test("a window whose contents are gone is not shown, though it doesn't say that it is destroyed", async () => {
    const w = world();
    w.net.arm("card"); w.pass();
    w.made[0]!.contents.gone = true;
    w.made[0]!.answer(230);
    expect(await w.ended()).toBe(false);
    expect(w.made[0]!.shown).toBe(false);
  });
});
