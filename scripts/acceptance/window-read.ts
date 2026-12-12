// The main window's own state, read when a press in it waits on a page that never says it is ready (the card row, step 58 of
// try 30: the sealed buttons in the main window never read themselves visible, while the island's did). Two views, both read
// only: what the window's page says of itself (its visibility, focus, place, display, and whether it draws frames: an offscreen
// window that stopped painting draws none), and what Electron says of the window (the test build's window seam, `state`: shown,
// minimized, focused, offscreen, painting, frame rate, throttled, bounds, display). Nothing here changes the window.
import type { Cdp } from "./cdp";

/** Evaluated in the main window's page: the page's own words for itself, and how many frames it drew in its first second. */
export const MAIN_PAGE_READ = `new Promise((done) => {
  let frames = 0;
  const t0 = performance.now();
  const tick = () => { frames++; if (performance.now() - t0 < 1000) requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  setTimeout(() => done(JSON.stringify({
    vis: document.visibilityState, focus: document.hasFocus(),
    at: [screenX, screenY, outerWidth, outerHeight], inner: [innerWidth, innerHeight], dpr: devicePixelRatio,
    screen: [screen.availLeft || 0, screen.availTop || 0, screen.width, screen.height],
    frames, timerMs: Math.round(performance.now() - t0),
  })), 1000);
})`;

const SEAM_LINE = /window: the test seam reads the main window: ([^\n]*)/g;

/** How many of the window seam's `state` lines a log holds (the next read's is the one after these). */
export function seamReads(log: string): number {
  return [...log.matchAll(SEAM_LINE)].length;
}

/** The newest `state` line's words after the first `before` lines, or undefined when there is none yet. */
export function seamReadAfter(log: string, before: number): string | undefined {
  const all = [...log.matchAll(SEAM_LINE)];
  return all.length > before ? all[all.length - 1]![1]!.trim() : undefined;
}

interface PageRead { vis: string; focus: boolean; at: number[]; inner: number[]; dpr: number; screen: number[]; frames: number; timerMs: number }

/** The two views in one line for a failure's dump. `page` is the page read's JSON, or a sentence for why there is none; `seam` the
 *  window seam's words, undefined when it did not answer; `asked` whether this run's app has the seam at all. */
export function mainWindowLine(page: string, seam: string | undefined, asked: boolean, waitedMs: number): string {
  let pageSays = page;
  try {
    const p = JSON.parse(page) as PageRead;
    pageSays = `its page says ${p.vis}${p.focus ? ", focused" : ", not focused"}, at (${p.at[0]}, ${p.at[1]}) ${p.at[2]}x${p.at[3]} (inside ${p.inner[0]}x${p.inner[1]}), `
      + `on a display of ${p.screen[2]}x${p.screen[3]} at (${p.screen[0]}, ${p.screen[1]}) scale ${p.dpr}, ${p.frames} frame(s) drawn in its first second (its 1 s timer took ${p.timerMs} ms)`;
  } catch { /* a sentence already */ }
  const electron = !asked ? "Electron's view not asked (this run's app has no window seam)"
    : seam === undefined ? `the window seam said nothing in ${Math.round(waitedMs / 1000)} s`
    : `Electron says ${seam}`;
  return `the main window: ${pageSays}; ${electron}`;
}

/** Reads both views now. Never throws: a view that can't be read says why. */
export async function mainWindowRead(cdp: Cdp, o: { appLog: () => string; ask?: () => void; waitMs?: number }): Promise<string> {
  const waitMs = o.waitMs ?? 3_000;
  const before = seamReads(o.appLog());
  o.ask?.();
  const session = cdp.mainPage();
  let page = "no page of the main window is attached";
  if (session !== undefined) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<string>((done) => { timer = setTimeout(() => done("its page did not answer in 5 s"), 5_000); });
    page = await Promise.race([cdp.evaluate(session, MAIN_PAGE_READ).then((v) => String(v)).catch((err: unknown) => `its page could not be read (${String(err).slice(0, 80)})`), late]);
    if (timer !== undefined) clearTimeout(timer);
  }
  let seam: string | undefined;
  if (o.ask !== undefined) {
    const t0 = Date.now();
    while ((seam = seamReadAfter(o.appLog(), before)) === undefined && Date.now() - t0 < waitMs) await new Promise((r) => setTimeout(r, 100));
  }
  return mainWindowLine(page, seam, o.ask !== undefined, waitMs);
}
