// electron main.cjs <page.html>: each way in a real window: what it costs a picture, how many pictures, layers, memory. A GitHub runner only.
const { app, BrowserWindow, contentTracing } = require("electron");
const { readFileSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
if (process.env.GITHUB_ACTIONS !== "true") { console.error("a GitHub runner only"); process.exit(2); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (l) => console.log(`[bench] ${l}`);
const cpu = () => { const o = {}; for (const m of app.getAppMetrics()) { const t = m.type === "Tab" ? "page" : m.type === "GPU" ? "graphics" : m.type === "Browser" ? "main" : null; if (t) o[t] = (o[t] ?? 0) + (m.cpu.cumulativeCPUUsage ?? NaN); } return o; };
const memory = () => { const o = {}; for (const m of app.getAppMetrics()) { const t = m.type === "Tab" ? "page" : m.type === "GPU" ? "graphics" : null; if (!t) continue; let mb = m.memory.workingSetSize / 1024; if (process.platform === "darwin") { const r = spawnSync("footprint", ["-p", String(m.pid)], { encoding: "utf8" }); const f = /phys_footprint: ([\d.]+) (KB|MB|GB)/.exec(r.stdout) ?? /Footprint: ([\d.]+) (KB|MB|GB)/.exec(r.stdout); if (f) mb = Number(f[1]) * { KB: 1 / 1024, MB: 1, GB: 1024 }[f[2]]; } o[t] = (o[t] ?? 0) + mb; } return o; };
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1280, height: 800, show: true, webPreferences: { backgroundThrottling: false } });
  win.setAlwaysOnTop(true); win.focus();
  await win.loadFile(process.argv.find((a) => a.endsWith("page.html")), { search: "way=still" });
  say(`scale ${await win.webContents.executeJavaScript("devicePixelRatio")}, ${process.platform}, gpu ${JSON.stringify(app.getGPUFeatureStatus().gpu_compositing)}`);
  const rows = [["still", 4], ["was", 4], ["was", 1], ["layers", 4], ["clock", 4, 30], ["strip", 4, 30], ["strip", 4, 12], ["was", 4, 30, 0], ["layers", 4, 30, 0], ["was", 4, 30, 2], ["layers", 4, 30, 2], ["strip", 4, 30, 2], ["was", 4]];
  for (const [way, marks, fps = 30, blur = 1] of rows) {
    await win.loadFile(process.argv.find((a) => a.endsWith("page.html")), { search: `way=${way}&marks=${marks}&fps=${fps}&blur=${blur}` });
    await sleep(4000);
    let layers = 0; const d = win.webContents.debugger;
    try { d.attach("1.3"); d.on("message", (_e, m, p) => { if (m === "LayerTree.layerTreeDidChange" && p.layers) layers = Math.max(layers, p.layers.filter((l) => l.drawsContent).length); }); await d.sendCommand("DOM.enable"); await d.sendCommand("LayerTree.enable"); await sleep(1500); await d.sendCommand("LayerTree.disable"); } catch (e) { say(`layers: ${e.message}`); } finally { try { d.removeAllListeners("message"); d.detach(); } catch {} }
    await sleep(1000);
    const T = 20, a = cpu(); await sleep(T * 1000); const b = cpu(), mem = memory();
    await contentTracing.startRecording({ included_categories: ["viz", "blink.animations", "devtools.timeline"] });
    await sleep(5000);
    const text = readFileSync(await contentTracing.stopRecording(), "utf8"); if (way === "was" && marks === 4 && blur === 1) say(`trace ${text.length}: ${[...new Set([...text.matchAll(/"name":"([^"]*(?:Draw|Swap|Commit)[^"]*)"/g)].map((m) => m[1]))].slice(0, 25).join(", ")}`);
    const n = (name) => (text.match(new RegExp(`"name":"${name}"`, "g")) ?? []).length;
    const draws = n("Display::DrawAndSwap") / 5, pct = (t) => (100 * (b[t] - a[t])) / T;
    const per = (t) => (draws > 0 ? ((10 * pct(t)) / draws).toFixed(2) : "-");
    say(`${way} x${marks}${way === "clock" || way === "strip" ? ` at ${fps}` : ""}${blur === 1 ? "" : blur === 0 ? " no blur" : " blur on a layer beside"}: page ${pct("page").toFixed(1)} %, graphics ${pct("graphics").toFixed(1)} %, main ${pct("main").toFixed(1)} %; ${draws.toFixed(1)} pictures/s, page frames ${(n("Layout") / 5).toFixed(1)} layouts/s ${(n("Commit") / 5).toFixed(1)} commits/s; a picture: page ${per("page")} ms, graphics ${per("graphics")} ms; layers ${layers}; memory page ${mem.page?.toFixed(0)} MB, graphics ${mem.graphics?.toFixed(0)} MB`);
  }
  { const t = await win.webContents.capturePage(); say(`picture ${t.getSize().width}`); }
  app.exit(0);
}).catch((e) => { console.error(e); app.exit(1); });
