// Run the actual wasm canvas with its MOSS panel client. Only the files produced
// by this job are served. There is no app account or external document in the test.
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { resolve, sep } from "node:path";

if (process.env.GITHUB_ACTIONS !== "true" || process.env.GITHUB_WORKFLOW !== "picture-craft")
  throw new Error("Run the canvas pictures on the CI runner");
const { chromium } = createRequire(new URL("../../plugins/moss/plugins/shell/package.json", import.meta.url))("playwright");
const client = resolve(process.argv[2]);
const dist = resolve(process.argv[3]);
const { id, name } = JSON.parse(readFileSync(resolve(client, "file.json"), "utf8"));
const paths = readdirSync(dist);
const wasm = paths.filter(p => p.startsWith(id) && p.endsWith("_bg.wasm"));
if (wasm.length !== 1) throw new Error("Expected one wasm file for " + id);
const files = { wasm: wasm[0], glue: wasm[0].replace(/_bg\.wasm$/, ".js") };
if (!paths.includes(files.glue)) throw new Error("Missing web module for " + id);
console.log(id, files, "wasm SHA-256", createHash("sha256").update(readFileSync(resolve(dist, files.wasm))).digest("hex"));

const origin = "http://127.0.0.1:8129";
const pageHTML = `<!doctype html><meta charset="utf-8"><meta name="color-scheme" content="light dark">
<style>html,body{margin:0;width:100%;height:100%;overflow:hidden}canvas{display:block;width:100%;height:100%;outline:none}</style><body></body>`;
async function serve(route) {
  const { pathname, origin: requested } = new URL(route.request().url());
  if (requested !== origin) return route.abort();
  const headers = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" };
  if (pathname === "/") return route.fulfill({ contentType: "text/html", body: pageHTML, headers });
  if (pathname === "/sample" || pathname === "/page.js")
    return route.fulfill({ path: resolve(client, pathname.slice(1)), headers });
  const path = resolve(dist, decodeURIComponent(pathname.replace(/^\/build\//, "")));
  if (!pathname.startsWith("/build/") || !path.startsWith(dist + sep) || !existsSync(path) || !statSync(path).isFile())
    return route.fulfill({ status: 404, headers });
  return route.fulfill({ path, headers, ...(path.endsWith(".wasm") ? { contentType: "application/wasm" } : {}) });
}

function printPicture(filename, png) {
  console.log(`@@BEGIN canvas ${filename} ${png.length} ${createHash("sha256").update(png).digest("hex")}`);
  const data = png.toString("base64");
  for (let i = 0; i < data.length; i += 3000) console.log("@@D " + data.slice(i, i + 3000));
  console.log("@@END canvas " + filename);
}

const browser = await chromium.launch();
const chrome = new Map();
try {
  for (const theme of ["light", "dark"]) {
    const context = await browser.newContext({ colorScheme: theme, viewport: { width: 1240, height: 800 }, locale: "en-US" });
    await context.route("**/*", serve);
    const page = await context.newPage();
    let drawn = false;
    const errors = [];
    page.on("console", message => { if (message.text() === "MOSS panel icon drawn") drawn = true; });
    page.on("pageerror", e => errors.push(e.name));
    await page.goto(origin);
    await page.evaluate(async ({ id, files, name }) => {
      const client = await import("/page.js");
      await client.show(id, files, name);
    }, { id, files, name });
    const canvas = page.locator("body > canvas").first();
    await canvas.waitFor({ state: "visible" });
    if (id === "lightcraft") {
      // The Photo library opens its first-run tour over the imported picture.
      // Press its Skip button on this version's fixed 1240 × 800 canvas.
      await canvas.click({ position: { x: 701, y: 474 }, delay: 80 });
      await page.mouse.move(10, 790);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    }
    const png = await canvas.screenshot({ scale: "css" });
    const pixels = await page.evaluate(async data => {
      const img = new Image();
      img.src = "data:image/png;base64," + data;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext("2d");
      ctx.drawImage(img, 0, 0);
      const rgba = ctx.getImageData(0, 0, c.width, c.height).data;
      const colors = new Set();
      let total = 0;
      const strip = c.width * Math.min(c.height, 64);
      for (let i = 0; i < rgba.length; i += 4) {
        colors.add((rgba[i] << 16) | (rgba[i + 1] << 8) | rgba[i + 2]);
        if (i < strip * 4) total += (rgba[i] + rgba[i + 1] + rgba[i + 2]) / 3;
      }
      return { width: c.width, height: c.height, colors: colors.size, toolbar: total / (255 * strip) };
    }, png.toString("base64"));
    chrome.set(theme, pixels.toolbar);
    console.log(id, theme, pixels, { drawn, errors });
    printPicture(id + "-preview-" + theme + ".png", png);
    if (!drawn || errors.length || pixels.width < 600 || pixels.height < 400 || pixels.colors < 16)
      throw new Error("The new controls did not draw cleanly in " + id);
    await context.close();
  }
  if (chrome.get("light") - chrome.get("dark") < 0.1)
    throw new Error(id + " did not show both toolbar appearances");
} finally {
  await browser.close();
}
