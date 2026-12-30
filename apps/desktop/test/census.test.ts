// How long a page that was just loaded may answer nothing is counted in the clock's looks alone. A process that ends brings a look at once, and a window
// whose page loads anew can bring a dozen in a moment: a part that was only just loading was then loaded again, as one that never answered.
import { expect, mock, test } from "bun:test";
import { EventEmitter } from "node:events";

const app = Object.assign(new EventEmitter(), { getAppMetrics: () => [] });
const win = { isDestroyed: () => false, webContents: { isDevToolsOpened: () => false, isLoadingMainFrame: () => false, mainFrame: { framesInSubtree: [] } } };
mock.module("electron", () => ({ app, ipcMain: {}, protocol: {}, webFrameMain: { fromId: () => undefined }, BrowserWindow: { getAllWindows: () => [win], fromId: () => win } }));

test("processes that end while a part is loading don't count as time it answered nothing; the clock's looks do", async () => {
  const { startCensus } = await import("../src/main/ui/electron");
  const looks: boolean[] = [];
  let silent = 0;
  const runtime = {
    documents: () => [], census: () => [],
    starting: () => [{ mount: "m2", load: "a", layer: "moss", windowId: 1 }],
    looked: (_p: unknown, answered: boolean, quiet: number) => { looks.push(answered); return looks.length >= quiet; },
    silent: () => { silent++; },
  };
  const census = (intervalMs: number) => startCensus(runtime as never, { stop: () => {}, stopped: new Set(), endPage: () => {}, intervalMs, silentMs: intervalMs * 3 }, () => {});
  const slow = census(60_000);
  for (let n = 0; n < 20; n++) app.emit("render-process-gone");
  await Bun.sleep(200);
  slow();
  expect([looks.length, silent]).toEqual([0, 0]);
  const quick = census(20);
  for (const until = Date.now() + 5_000; silent === 0 && Date.now() < until;) await Bun.sleep(10);
  quick();
  expect(silent).toBeGreaterThan(0);
  expect(looks.length).toBeGreaterThanOrEqual(3);
});
