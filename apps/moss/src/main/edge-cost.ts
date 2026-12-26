// In the offscreen window test only. Electron's dirty rectangle counts output
// pixels, including composited layers. Canvas draws alone can't tell their area.
import { app, type BrowserWindow, type Rectangle } from "electron";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function watchPaint(win: BrowserWindow) {
  const [width, height] = win.getContentSize();
  const rectangles = new Map<string, number>();
  let paints = 0, pixels = 0, full = 0;
  const painted = (_: unknown, box: Rectangle) => {
    const key = [box.x, box.y, box.width, box.height].join(",");
    rectangles.set(key, (rectangles.get(key) ?? 0) + 1);
    paints++;
    pixels += box.width * box.height;
    if (box.width >= width! && box.height >= height!) full++;
  };
  win.webContents.on("paint", painted);
  return () => {
    win.webContents.removeListener("paint", painted);
    return { width, height, paints, pixels, full, boxes: [...rectangles].sort((a, b) => b[1] - a[1]).slice(0, 5) };
  };
}

// Separate diagnostics after the real 10 s sample. Keep the same faces, words,
// blurs and geometry. Only which elements get their own layers varies.
export async function edgeStudy(win: BrowserWindow, cpu: () => number) {
  const wc = win.webContents;
  const pause = (ms: number) => new Promise<void>(ok => { setTimeout(ok, ms); });
  const runs: unknown[] = [];
  const status = app.getGPUFeatureStatus();
  const sizes = await wc.executeJavaScript(`(() => {
    const messages = document.querySelector(".messages");
    const boxes = selector => [...document.querySelectorAll(selector)].map(e => {
      const {x,y,width,height} = e.getBoundingClientRect();
      return [x,y,width,height].map(Math.round);
    });
    return { dpr: devicePixelRatio, top: messages.scrollTop, page: messages.scrollHeight,
      faces: boxes("canvas[data-mood=thinking]"), edges: boxes(".soft-edge"), light: boxes(".step__letters"),
      glass: [...document.querySelectorAll(".conversation *")].filter(e => getComputedStyle(e).backdropFilter !== "none" && e.clientWidth).map(e => [e.clientWidth, e.clientHeight, getComputedStyle(e).backdropFilter]) };
  })()`);
  const base = ".conversation[data-floating]:not(:has(.card))";
  const variants = {
    normal: "",
    header: base + " > .conversation__head { will-change: transform !important; }",
    letters: ".status-line [data-shines] > .step__letters { will-change: transform; }",
    edge: base + " > .soft-edge { will-change: transform; }",
  };
  // The damage of a compositor frame can be much larger than the individual
  // layers that were painted to make it. Count the two separately.
  const clips = new Map<string, number>();
  const layer = (_: unknown, method: string, data: { clip?: Rectangle }) => {
    if (method !== "LayerTree.layerPainted" || !data.clip) return;
    const key = data.clip.width + "x" + data.clip.height;
    clips.set(key, (clips.get(key) ?? 0) + 1);
  };
  wc.debugger.attach("1.3");
  wc.debugger.on("message", layer);
  try {
    await wc.debugger.sendCommand("LayerTree.enable");
    for (const [name, css] of Object.entries(variants)) {
      const key = css ? await wc.insertCSS(css) : undefined;
      try {
        await pause(250);
        await wc.executeJavaScript("window.__mossFaceMeasure.reset()");
        const end = watchPaint(win);
        clips.clear();
        const before = cpu(), from = performance.now();
        await pause(3500);
        const seconds = (performance.now() - from) / 1000, gpu = cpu() - before;
        const picture = end();
        const faces = await wc.executeJavaScript("window.__mossFaceMeasure.read()");
        runs.push({ name, ...picture, layers: [...clips].sort((a, b) => b[1] - a[1]).slice(0, 6), frames: faces.frames, thinking: faces.thinkingDraws, seconds: +seconds.toFixed(3), cpuPercent: +(100 * gpu / seconds).toFixed(2) });
        if (process.env.RUNNER_TEMP) {
          const out = join(process.env.RUNNER_TEMP, "pictures", "moss");
          mkdirSync(out, { recursive: true });
          writeFileSync(join(out, name + "-usual.png"), (await wc.capturePage()).toPNG());
        }
      } finally { if (key !== undefined) await wc.removeInsertedCSS(key); }
    }
  } finally {
    wc.debugger.removeListener("message", layer);
    wc.debugger.detach();
  }
  return { sizes, compositor: status.gpu_compositing, raster: status.rasterization, runs };
}
