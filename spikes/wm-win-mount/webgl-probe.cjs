// Lane WM: what an Electron page can draw on this runner (run as `electron webgl-probe.cjs`), printed as one
// `[webgl] {...}` line: the GPU feature status, and whether a page gets a WebGL and a WebGL 2 context and from which
// renderer. Offscreen: no window is shown. Used with and without d3dcompiler_47.dll beside the Electron executable.
const { app, BrowserWindow } = require("electron");
const done = (o) => { console.log(`[webgl] ${JSON.stringify(o)}`); app.exit(0); };
setTimeout(() => done({ error: "timed out after 45 s" }), 45_000);
app.whenReady().then(async () => {
  try {
    const status = app.getGPUFeatureStatus();
    const w = new BrowserWindow({ show: false, width: 400, height: 300, webPreferences: { offscreen: true } });
    await w.loadURL("data:text/html,<canvas id=c width=64 height=64></canvas>");
    const page = await w.webContents.executeJavaScript(`(() => {
      const out = {};
      for (const kind of ["webgl", "webgl2"]) {
        const c = document.createElement("canvas");
        const gl = c.getContext(kind);
        if (!gl) { out[kind] = null; continue; }
        const dbg = gl.getExtension("WEBGL_debug_renderer_info");
        gl.clearColor(1, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
        const px = new Uint8Array(4); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
        out[kind] = { renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER), cleared: Array.from(px) };
      }
      return out;
    })()`);
    const info = await app.getGPUInfo("basic").catch((e) => ({ error: String(e) }));
    done({ status, page, gpu: (info.gpuDevice || []).map((d) => d.driverVendor || d.vendorId) });
  } catch (e) {
    done({ error: String(e && e.stack || e) });
  }
});
