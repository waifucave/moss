// The fixed drawing MOSS's own drawing is measured beside (test-runs.ts `runIdleMeasure`; test builds only).
import { BrowserWindow, session } from "electron";
import { diffCpu, snapshotCpu } from "./test-runs";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What one picture of a fixed drawing costs the graphics process on this computer, in ms: nothing of MOSS is in it, so it tells a slow
 *  processor from an app that draws too much. One shape, 24 times a second, in a window as large as MOSS's and drawn the same way: large
 *  enough that a few seconds of it are many ticks of the system's clock. `drawn` counts what the window painted. */
export async function referencePicture(seconds: number): Promise<{ drawn: number; gpuSeconds: number }> {
  const page = `<!doctype html><body style="margin:0;background:#fff"><canvas width="960" height="600" style="position:absolute;left:160px;top:110px"></canvas><script>
    let n = 0; const x = document.querySelector("canvas").getContext("2d");
    setInterval(() => { n++; x.clearRect(0, 0, 960, 600); x.fillStyle = "#e86a4f"; x.beginPath(); x.ellipse(480, 300, 400 + 40 * Math.sin(n / 6), 250, n / 20, 0, 7); x.fill(); }, 1000 / 24);
  </script></body>`;
  const w = new BrowserWindow({ show: false, width: 1280, height: 820, webPreferences: { offscreen: true, backgroundThrottling: false, sandbox: true, session: session.fromPartition("moss-measure") } });
  try {
    await w.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page)}`);
    w.webContents.setFrameRate(60);
    await sleep(700);
    let drawn = 0;
    w.webContents.on("paint", () => { drawn++; });
    const before = snapshotCpu();
    await sleep(seconds * 1000);
    const cpu = diffCpu(before, snapshotCpu());
    return { drawn, gpuSeconds: cpu.byType.GPU ?? 0 };
  } finally {
    w.destroy();
  }
}
