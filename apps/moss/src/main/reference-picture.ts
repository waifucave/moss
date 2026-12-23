// The fixed drawing MOSS's own drawing is measured beside (test-runs.ts `runIdleMeasure`; test builds only).
import { BrowserWindow, session } from "electron";
import { diffCpu, snapshotCpu } from "./test-runs";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What one picture of a fixed drawing costs the graphics process on this computer, in ms: nothing of MOSS is in it, so it tells a slow
 *  processor from an app that draws too much. Two small round shapes, 24 times a second, in a window as large as MOSS's and drawn the same way. */
export async function referencePicture(seconds: number): Promise<{ drawn: number; gpuSeconds: number }> {
  const page = `<!doctype html><body style="margin:0;background:#fff"><canvas width="48" height="48" style="position:absolute;left:14px;top:60px"></canvas><canvas width="48" height="48" style="position:absolute;left:640px;top:20px"></canvas><script>
    let n = 0; window.drawn = () => n;
    setInterval(() => { n++; for (const c of document.querySelectorAll("canvas")) { const x = c.getContext("2d"), r = 18 + 4 * Math.sin(n / 6); x.clearRect(0, 0, 48, 48);
      x.fillStyle = "#e86a4f"; x.beginPath(); x.ellipse(24, 24, r, r - 2, n / 20, 0, 7); x.fill(); x.fillStyle = "#111"; for (const d of [-6, 6]) { x.beginPath(); x.arc(24 + d, 22, 3, 0, 7); x.fill(); } } }, 1000 / 24);
  </script></body>`;
  const w = new BrowserWindow({ show: false, width: 1280, height: 820, webPreferences: { offscreen: true, backgroundThrottling: false, sandbox: true, session: session.fromPartition("moss-measure") } });
  try {
    await w.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page)}`);
    w.webContents.setFrameRate(60);
    await sleep(700);
    const count = async (): Promise<number> => Number(await w.webContents.executeJavaScript("window.drawn()"));
    const from = await count(), before = snapshotCpu();
    await sleep(seconds * 1000);
    const cpu = diffCpu(before, snapshotCpu());
    return { drawn: await count() - from, gpuSeconds: cpu.byType.GPU ?? 0 };
  } finally {
    w.destroy();
  }
}
