// A probe, on GitHub's runners only: what a moving face costs the graphics process over a conversation whose ends go soft, drawn in different ways.
const { app, BrowserWindow } = require("electron");
if (process.env.GITHUB_ACTIONS !== "true") { console.error("only on a runner"); process.exit(1); }
const { join } = require("node:path"), { writeFileSync } = require("node:fs");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cpu = () => { const o = {}; for (const m of app.getAppMetrics()) o[m.type] = (o[m.type] ?? 0) + (m.cpu.cumulativeCPUUsage ?? 0); return o; };
app.whenReady().then(async () => {
  const out = process.argv.at(-1), offscreen = process.env.BENCH_OFFSCREEN === "1";
  const win = new BrowserWindow({ width: 1000, height: 760, show: !offscreen, webPreferences: { offscreen, backgroundThrottling: false } });
  if (offscreen) win.webContents.setFrameRate(60);
  console.log(`[bench] ${process.platform} offscreen ${offscreen} gpu ${JSON.stringify(app.getGPUFeatureStatus().gpu_compositing)}`);
  const rows = [["", 24], ["nofoot", 24], ["nofoot only1", 24], ["nofoot only2", 24], ["nofoot only3", 24], ["nofoot nomask", 24], ["nofoot split", 24], ["nofoot splitw", 24], ["nofoot splito", 24], ["split", 24], ["split plaincapsule", 24], ["split", 12], ["noblur", 24], ["", 24]];
  for (const [way, fps] of rows) {
    await win.loadFile(join(__dirname, "page.html"), { search: `way=${encodeURIComponent(way)}&fps=${fps}` });
    await sleep(2500);
    const n = () => win.webContents.executeJavaScript("window.drawn");
    const d0 = await n(), a = cpu(); await sleep(8000); const b = cpu(), d1 = await n();
    console.log(`[bench] ${(way || "as designed").padEnd(22)} ${String(((d1 - d0) / 8).toFixed(1)).padStart(5)} drawn/s  graphics ${(100 * ((b.GPU ?? 0) - (a.GPU ?? 0)) / 8).toFixed(1)} %  page ${(100 * ((b.Tab ?? 0) - (a.Tab ?? 0)) / 8).toFixed(1)} %`);
    if (fps === 24) writeFileSync(join(out, `${(way || "designed").replace(/ /g, "-")}.png`), (await win.webContents.capturePage()).toPNG());
  }
  app.exit(0);
}).catch((e) => { console.error(e); app.exit(1); });
