// Run the actual wasm canvas with its MOSS panel client. Only the files produced
// by this job are served. There is no app account or external document in the test.
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { createReadStream, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { extname, resolve, sep } from "node:path";

if (process.env.GITHUB_ACTIONS !== "true" || process.env.GITHUB_WORKFLOW !== "picture-craft")
  throw new Error("Run the canvas pictures on the CI runner");
const { chromium } = createRequire(new URL("../../plugins/moss/plugins/shell/package.json", import.meta.url))("playwright");
const client = resolve(process.argv[2]);
const dist = resolve(process.argv[3]);
const { id, name, files, rail, fontRows } = JSON.parse(readFileSync(resolve(client, "file.json"), "utf8"));
// Stream large editors directly into Chromium. Sending a wasm file through
// Playwright's JSON protocol first requires a full extra base64 copy.
const binary = resolve(dist, files.wasm);
const digest = createHash("sha256");
for await (const chunk of createReadStream(binary)) digest.update(chunk);
console.log(id, files, statSync(binary).size, "bytes, wasm SHA-256", digest.digest("hex"));

const pageHTML = `<!doctype html><meta charset="utf-8"><meta name="color-scheme" content="light dark">
<style>html,body{margin:0;width:100%;height:100%;overflow:hidden}canvas{display:block;width:100%;height:100%;outline:none}</style><body></body>`;
const mime = {
  ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm", ".json": "application/json",
  ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf", ".png": "image/png", ".svg": "image/svg+xml",
};
function serve(req, res) {
  const headers = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" };
  const path = new URL(req.url, "http://127.0.0.1").pathname;
  if (path === "/") return res.writeHead(200, { ...headers, "Content-Type": "text/html" }).end(pageHTML);
  const local = path === "/sample" || path === "/page.js";
  const file = local ? resolve(client, path.slice(1)) : resolve(dist, decodeURIComponent(path.slice("/build/".length)));
  if (!local && (!path.startsWith("/build/") || !file.startsWith(dist + sep))) return res.writeHead(404, headers).end();
  const stat = statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) return res.writeHead(404, headers).end();
  res.writeHead(200, { ...headers, "Content-Type": mime[extname(file)] ?? "application/octet-stream", "Content-Length": stat.size });
  createReadStream(file).on("error", () => res.destroy()).pipe(res);
}

function printPicture(filename, png) {
  console.log(`@@BEGIN canvas ${filename} ${png.length} ${createHash("sha256").update(png).digest("hex")}`);
  const data = png.toString("base64");
  for (let i = 0; i < data.length; i += 3000) console.log("@@D " + data.slice(i, i + 3000));
  console.log("@@END canvas " + filename);
}

const browser = await chromium.launch();
const server = createServer(serve).listen(0, "127.0.0.1");
await once(server, "listening");
const origin = "http://127.0.0.1:" + server.address().port;
const chrome = new Map();
try {
  for (const theme of ["light", "dark"]) {
    const context = await browser.newContext({ colorScheme: theme, viewport: { width: 1240, height: 800 }, locale: "en-US" });
    await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const page = await context.newPage();
    let drawn = false;
    const errors = [];
    const marks = [];
    page.on("console", message => {
      if (message.text() === "MOSS panel icon drawn") drawn = true;
      const hit = message.text().match(/^MOSS (Vector|Font) ink (\d+) (\d+) (\d+)$/);
      if (hit && hit[1] === (id === "vectorcraft" ? "Vector" : "Font"))
        marks.push({ slot: Number(hit[2]), x: Number(hit[3]), y: Number(hit[4]) });
      if (/^MOSS preview (starting|ready|opened|appearance)$/.test(message.text())) console.log(id, theme, message.text());
    });
    page.on("crash", () => console.error(id, theme, "canvas page crashed"));
    page.on("pageerror", e => errors.push(e.name));
    await page.goto(origin);
    await page.evaluate(async ({ id, files, name }) => {
      const client = await import("/page.js");
      await client.show(id, files, name);
    }, { id, files, name });
    const canvas = page.locator("body > canvas").first();
    await canvas.waitFor({ state: "visible" });
    if (id === "lightcraft") {
      // In a MOSS panel the bundled editor already starts without a tour.
      // Rest over the sample image so no toolbar tooltip covers the controls.
      await page.mouse.move(460, 340);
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
    if (id === "wordcraft") {
      // The registry, the text glyphs and the disclosure widget draw in
      // different crates. Match every position, including repeated arrows.
      const keys = [...new Set(fontRows.flat())];
      const missing = [];
      const rows = fontRows.map((row, i) => {
        const y = marks.find(m => keys[m.slot] === (i === 0 ? "grow" : "bold"))?.y;
        const hits = marks.filter(m => y !== undefined && Math.abs(m.y - y) <= 5 && m.x >= (i === 0 ? 140 : 0) && m.x <= 570)
          .sort((a, b) => a.x - b.x);
        let x = -1;
        const buttons = [];
        for (const key of row) {
          const hit = hits.find(m => keys[m.slot] === key && m.x > x + 3);
          if (hit) { buttons.push(hit); x = hit.x; }
          else missing.push(key);
        }
        console.log("MOSS Font row", i, hits.map(m => keys[m.slot] + "@" + m.x).join(" "));
        return buttons;
      });
      const clip = { x: 0, y: 64, width: 525, height: 94 };
      printPicture("wordcraft-strip-" + theme + ".png", await page.screenshot({ clip, scale: "css" }));
      console.log("MOSS Font group", theme, rows.flat().length, "missing", missing);
      if (rows[0]?.length !== 8 || rows[1]?.length !== 15 || missing.length || rows[0][0].y >= rows[1][0].y)
        throw new Error("Missing MOSS controls in the Documents font group");
    }
    if (id === "vectorcraft") {
      // Only count paint events for the 22 buttons in the same right-hand
      // column, in order. A matching command elsewhere cannot satisfy it.
      const columns = [...new Set(marks.map(m => m.x))].map(x => {
        let y = -1;
        const buttons = [];
        for (let slot = 0; slot < rail.length; slot++) {
          const match = marks.filter(m => m.slot === slot && Math.abs(m.x - x) <= 2 && m.y > y)
            .sort((a, b) => a.y - b.y)[0];
          if (match) { buttons.push(match); y = match.y; }
        }
        return { x, buttons };
      });
      const column = columns.sort((a, b) => b.buttons.length - a.buttons.length)[0];
      const missing = rail.filter((_, slot) => !column?.buttons.some(m => m.slot === slot));
      console.log("MOSS Vector column", theme, column?.buttons.length ?? 0, "missing", missing);
      if (column) {
        const clip = { x: column.x - 16, y: 0, width: 32, height: 800 };
        printPicture("vectorcraft-strip-" + theme + ".png", await page.screenshot({ clip, scale: "css" }));
      }
      if (rail.length !== 22 || missing.length) throw new Error("Missing MOSS controls in Vector's right column");
    }
    if (!drawn || errors.length || pixels.width < 600 || pixels.height < 400 || pixels.colors < 16)
      throw new Error("The new controls did not draw cleanly in " + id);
    await context.close();
  }
  if (chrome.get("light") - chrome.get("dark") < 0.1)
    throw new Error(id + " did not show both toolbar appearances");
} finally {
  server.close();
  await browser.close();
}
