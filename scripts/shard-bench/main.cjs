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
  // The film: what a person would have to tell apart. Each picture drawn at the screen's pace beside the one the clock shows at that moment.
  if (process.env.FILM === "1") {
    for (const seed of ["session-5", "s1", "a", "f", "e"]) {
      await win.loadFile(process.argv.find((a) => a.endsWith("page.html")), { search: `way=film&marks=2&seed=${seed}` });
      await sleep(800);
      const js = (c) => win.webContents.executeJavaScript(c);
      const film = await js("({ ...film, put: undefined })"), boxes = await js("[...document.querySelectorAll('.m')].slice(0, 2).map((m) => { const r = m.getBoundingClientRect(); return { x: Math.floor(r.x) - 3, y: Math.floor(r.y) - 3, width: 22, height: 22 }; })");
      const frames = [], N = Math.min(400, Math.round(film.seconds * 60));
      let worst = 0, sum = 0, count = 0, step = 0, before;
      for (let f = 0; f < N; f++) {
        await js(`(() => { film.put.forEach((p) => p(${f / 60})); return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); })()`);
        const [a, b] = [await win.webContents.capturePage(boxes[0]), await win.webContents.capturePage(boxes[1])].map((x) => x);
        const pa = a.toBitmap(), pb = b.toBitmap();
        for (let i = 0; i < pa.length; i++) { const d = Math.abs(pa[i] - pb[i]); if (d > worst) worst = d; sum += d; count++; }
        if (before) for (let i = 0; i < pb.length; i++) step = Math.max(step, Math.abs(pb[i] - before[i]));
        before = pb;
        if (f % 2 === 0) frames.push([pa, pb, a.getSize()]);
      }
      say(`film ${seed} (${film.whole ?? "breathes"}, ${film.seconds} s) at ${film.pace}: the two differ by at most ${worst} of 255 in any point of any picture, ${(sum / count).toFixed(3)} on average; the clock's longest step ${step}`);
      const { width, height } = frames[0][2], raw = Buffer.concat(frames.flatMap(([x, y]) => [x, y]));
      const packed = require("node:zlib").deflateSync(raw, { level: 9 });
      console.log(`@@FILM ${seed} ${raw.length / frames.length / 2 / 4 / (Math.sqrt(raw.length / frames.length / 8) | 0)} ${frames.length} ${width}x${height} ${raw.length}`);
      for (const l of packed.toString("base64").match(/.{1,3000}/g)) console.log(`@@F ${seed} ${l}`);
    }
    app.exit(0); return;
  }
  const rows = [["still", 4], ["was", 4], ["one-clock", 4, 0], ["one-clock", 4, 30], ["one-clock", 1, 0], ["was", 4, 30, 0], ["one-clock", 4, 0, 0], ["was", 4], ["one-clock", 4, 0]];
  for (const [way, marks, fps = 30, blur = 1] of rows) {
    await win.loadFile(process.argv.find((a) => a.endsWith("page.html")), { search: `way=${way}&marks=${marks}&fps=${fps}&blur=${blur}` });
    await sleep(4000);
    let layers = 0; const d = win.webContents.debugger;
    try { d.attach("1.3"); d.on("message", (_e, m, p) => { if (m === "LayerTree.layerTreeDidChange" && p.layers) layers = Math.max(layers, p.layers.filter((l) => l.drawsContent).length); }); await d.sendCommand("DOM.enable"); await d.sendCommand("LayerTree.enable"); await sleep(1500); await d.sendCommand("LayerTree.disable"); } catch (e) { say(`layers: ${e.message}`); } finally { try { d.removeAllListeners("message"); d.detach(); } catch {} }
    await sleep(1000);
    const T = 20, a = cpu(); await sleep(T * 1000); const b = cpu(), mem = memory();
    await contentTracing.startRecording({ included_categories: ["viz", "blink.animations", "devtools.timeline"] });
    await sleep(5000);
    const text = readFileSync(await contentTracing.stopRecording(), "utf8"); if (way === "was" && marks === 4 && blur === 1) say(`trace ${text.length}: ${Object.entries([...text.matchAll(/"name":\s*"([^"]+)"/g)].reduce((o, m) => ((o[m[1]] = (o[m[1]] ?? 0) + 1), o), {})).sort((x, y) => y[1] - x[1]).slice(0, 30).map(([k, v]) => `${k} ${v}`).join(", ")}`);
    const n = (name) => (text.match(new RegExp(`"name":"${name}"`, "g")) ?? []).length;
    const draws = n("Display::DrawAndSwap") / 5, pct = (t) => (100 * (b[t] - a[t])) / T;
    const per = (t) => (draws > 0 ? ((10 * pct(t)) / draws).toFixed(2) : "-");
    say(`${way} x${marks}${way !== "was" && way !== "still" ? ` at ${fps || "its pace"}` : ""}${blur === 1 ? "" : blur === 0 ? " no blur" : " blur on a layer beside"}: page ${pct("page").toFixed(1)} %, graphics ${pct("graphics").toFixed(1)} %, main ${pct("main").toFixed(1)} %; ${draws.toFixed(1)} pictures/s, page frames ${(n("Layout") / 5).toFixed(1)} layouts/s ${(n("Commit") / 5).toFixed(1)} commits/s; a picture: page ${per("page")} ms, graphics ${per("graphics")} ms; layers ${layers}; memory page ${mem.page?.toFixed(0)} MB, graphics ${mem.graphics?.toFixed(0)} MB`);
  }
  { const t = await win.webContents.capturePage(); say(`picture ${t.getSize().width}`); }
  app.exit(0);
}).catch((e) => { console.error(e); app.exit(1); });
