// The apps' one way out (`src/leaving.ts`): at once, unless an answer to one of the app's own pages is still going out.
import { expect, test } from "bun:test";
import { Answers, Leaving, LONGEST_MS, SETTLE_MS } from "../src/leaving";

type Listener = (d: { id: number }) => void;
function world(o: { loading?: boolean; stopsAfter?: number } = {}) {
  let at = 0;
  const due: { fn: () => void; at: number }[] = [], exits: { code: number; at: number }[] = [], said: string[] = [], closed: number[] = [];
  const heard: Partial<Record<"onResponseStarted" | "onCompleted" | "onErrorOccurred", Listener>> = {};
  let willQuit!: (e: { preventDefault(): void }) => void;
  const later = (fn: () => void, ms: number) => void due.push({ fn, at: at + ms });
  const answers = new Answers();
  answers.watch({ webRequest: { onResponseStarted: (f) => { heard.onResponseStarted = f; }, onCompleted: (f) => { heard.onCompleted = f; }, onErrorOccurred: (f) => { heard.onErrorOccurred = f; } } });
  // A window that goes takes its answers with it, a moment later.
  const window = { gone: false, isDestroyed() { return this.gone; }, destroy() { this.gone = true; closed.push(at); if (o.stopsAfter !== undefined) later(() => heard.onErrorOccurred!({ id: 1 }), o.stopsAfter); }, webContents: { isLoading: () => o.loading === true } };
  const leaving = new Leaving({ app: { exit: (code) => void exits.push({ code, at }), on: (_e, fn) => { willQuit = fn; } }, answers, windows: () => [window], log: (l) => void said.push(l), clock: { now: () => at, later } });
  const run = () => { while (due.length > 0 && exits.length === 0) { due.sort((a, b) => a.at - b.at); const next = due.shift()!; at = next.at; next.fn(); } };
  /** Electron's own quit: its windows are closed, and it asks once more. */
  const quits = () => { window.destroy(); let held = false; willQuit({ preventDefault: () => { held = true; } }); return held; };
  return { answers, leaving, window, exits, said, closed, begins: () => heard.onResponseStarted!({ id: 1 }), ends: () => heard.onCompleted!({ id: 1 }), run, quits };
}

test("nothing goes out to a page: it ends at once, by its own Quit and by the system's, and its windows are left to Electron", () => {
  const w = world();
  w.begins(); w.ends();
  w.leaving.exit(3);
  expect([w.exits, w.closed, w.said]).toEqual([[{ code: 3, at: 0 }], [], []]);
  expect(world().quits()).toBe(false);
});

test("an answer is still going out: the windows go first, and the app a moment after the answer stopped", () => {
  const w = world({ stopsAfter: 45 });
  w.begins();
  w.leaving.exit();
  expect([w.exits, w.closed, w.leaving.ending]).toEqual([[], [0], true]);
  w.leaving.exit();
  w.run();
  expect(w.exits).toHaveLength(1);
  expect(w.exits[0]!.at).toBeGreaterThanOrEqual(45 + SETTLE_MS);
  expect(w.exits[0]!.at).toBeLessThan(45 + SETTLE_MS + 30);
  expect(w.said).toHaveLength(1);
});

test("a page that loads with no answer begun is waited for the moment alone", () => {
  const w = world({ loading: true });
  w.leaving.exit();
  w.run();
  expect(w.exits).toEqual([{ code: 0, at: SETTLE_MS }]);
});

test("a logout or an update's install, which Electron carries out itself, is held for the same moment", () => {
  const w = world({ stopsAfter: 20 });
  w.begins();
  expect(w.quits()).toBe(true);
  w.run();
  expect(w.exits).toHaveLength(1);
  expect(w.exits[0]!.at).toBeLessThan(20 + SETTLE_MS + 30);
});

test("an answer that never stops keeps nobody for a second", () => {
  const w = world();
  w.begins();
  w.leaving.exit();
  w.run();
  expect(w.exits).toEqual([{ code: 0, at: LONGEST_MS }]);
  expect(LONGEST_MS).toBeLessThan(1_000);
});
