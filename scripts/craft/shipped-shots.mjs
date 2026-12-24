// Pictures of a web build exactly as it ships: the files of the run's own artifact (after) or of the build a person has
// today (before), opened by the panel's own client with the same sample, appearance and size, at two pixels to a point so
// a 16 px button can be judged. Nothing is added to the build. A scene is a click or two in the editor, then a picture.
//
// An editor in the Quiet style (scripts/craft/quiet.ts) is pictured with the panel's own strip over it, at the two sizes
// of the page the style was picked from, and its scenes say at which. A step is a place on the canvas ({x, y}, from its
// middle when `from` is "middle"), a button of the strip or its menu ({press}), a key, words to type ({type}), an editor command
// ({run}), a word to its control door ({ask}), or a command whose file is kept beside the pictures ({file}).
// A step with `wait` is taken that many seconds later: after work the editor does by itself, such as cleaning a photo.
// A scene with `photo` gives a signature on paper, as a phone takes it, not one on nothing.
// A scene with `ink` says where the ink of its stroke has to be.
// In PDF also: a control by its name, pressed with the mouse ({at}), names that may not show ({gone}), and a save as MOSS asks
// for it, whose file has to be a PDF ({save}: `then` answers what it asks first, `wait` seconds later; `again` opens the saved file; `closed` is what is said when nothing is saved). A scene with `scan` opens a scanned page in place of the sample; `"large"` is an A4 page at 600 dpi.
// A scene with `reader` has a stand-in for the computer's text recognition that answers after so many seconds.
// A step with `clock` says how long the page stood still during that many seconds after it: the frames that came late.
//
//   node scripts/craft/shipped-shots.mjs <client folder> <build folder> <out folder> <before|after>
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { createReadStream, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { extname, join, resolve, sep } from "node:path";
import { scannedPage, scannedWords, signaturePicture } from "./scanned-page.mjs";

if (process.env.GITHUB_ACTIONS !== "true") throw new Error("Run the pictures on the CI runner");
const { chromium } = createRequire(new URL("../../plugins/moss/plugins/shell/package.json", import.meta.url))("playwright");
const [client, dist, out] = process.argv.slice(2, 5).map(p => resolve(p));
const label = process.argv[5];
const { id, name, files } = JSON.parse(readFileSync(join(client, "file.json"), "utf8"));
const scenes = JSON.parse(readFileSync(new URL("../../vendor/craft/scenes.json", import.meta.url), "utf8"))[id] ?? [];
// SCENES=<name,…> takes only these.
const only = (process.env.SCENES ?? "").split(",").map(s => s.trim()).filter(Boolean);
mkdirSync(out, { recursive: true });
const digest = createHash("sha256").update(readFileSync(join(dist, files.wasm))).digest("hex");
console.log(`${id} ${label}: ${files.wasm} SHA-256 ${digest}`);

const pageHTML = `<!doctype html><meta charset="utf-8"><meta name="color-scheme" content="light dark">
<style>html,body{margin:0;width:100%;height:100%;overflow:hidden}canvas{display:block;width:100%;height:100%;outline:none}</style><body></body>`;
const mime = { ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm", ".json": "application/json", ".ttf": "font/ttf", ".otf": "font/otf" };
const server = createServer((req, res) => {
  const headers = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" };
  const path = new URL(req.url, "http://127.0.0.1").pathname;
  if (path === "/") return res.writeHead(200, { ...headers, "Content-Type": "text/html" }).end(pageHTML);
  const local = path === "/sample" || path === "/page.js";
  const file = local ? join(client, path.slice(1)) : resolve(dist, decodeURIComponent(path.slice("/build/".length)));
  const stat = local || (path.startsWith("/build/") && file.startsWith(dist + sep)) ? statSync(file, { throwIfNoEntry: false }) : undefined;
  if (!stat?.isFile()) return res.writeHead(404, headers).end();
  res.writeHead(200, { ...headers, "Content-Type": mime[extname(file)] ?? "application/octet-stream", "Content-Length": stat.size });
  createReadStream(file).on("error", () => res.destroy()).pipe(res);
}).listen(0, "127.0.0.1");
await once(server, "listening");
const origin = "http://127.0.0.1:" + server.address().port;
const settle = page => page.evaluate(() => new Promise(done => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(done)), 700)));

// Two pixels to a point has to be the browser's own (an emulated density leaves the canvas's device pixel box at one, and the
// editor then draws half the width and is stretched), so the window has the size and the page no emulated viewport.
// `mac`: the page is told that it runs on a Mac, whose signs the shortcuts then have to be written in.
const onMac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
async function open(theme, size, { mac = false, scan = false, photo = false, reader = 0 } = {}) {
  const browser = await chromium.launch({ args: ["--force-device-scale-factor=2", `--window-size=${size.width},${size.height}`] });
  const context = await browser.newContext({ colorScheme: theme, viewport: null, locale: "en-US", ...(mac ? { userAgent: onMac } : {}) });
  if (mac) await context.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "platform", { get: () => "MacIntel" });
    Object.defineProperty(Navigator.prototype, "userAgentData", { get: () => ({ platform: "macOS" }) });
  });
  await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  if (scan) {
    const body = await scannedPage(context, scan === "large");
    await context.route(origin + "/sample", route => route.fulfill({ body, contentType: "application/pdf", headers: { "Cross-Origin-Resource-Policy": "same-origin" } }));
  }
  // A stand-in for the computer's own text recognition (plugins/creative/client/reader.ts), which this runner has none of: it knows the scanned
  // page of scanned-page.mjs and answers after so many seconds.
  if (reader) await context.addInitScript(([seconds, lines]) => {
    globalThis.mossReader = {
      about: async () => ({ languages: [["en-US", "English"], ["fr-FR", "French"], ["de-DE", "German"], ["ja-JP", "Japanese"]], preferred: "en-US" }),
      open() {
        const port = { onmessage: null, onerror: null, terminate() {}, postMessage(m) {
          if (m.type !== "page") return;
          const k = m.width / 1240;
          setTimeout(() => port.onmessage?.({ data: { type: "lines", id: m.id, lines: JSON.stringify(lines.map(l => l.map(([w, x0, y0, x1, y1]) => [w, x0 * k, y0 * k, x1 * k, y1 * k, 100]))) } }), seconds * 1000);
        } };
        return port;
      },
    };
  }, [reader, await scannedWords(context)]);
  const page = await context.newPage();
  page.on("filechooser", async chooser => chooser.setFiles({ name: "signature.png", mimeType: "image/png", buffer: await signaturePicture(context, photo) }));
  const errors = [];
  page.on("pageerror", e => errors.push(String(e.message).slice(0, 300)));
  page.on("console", m => { if (["warning", "error"].includes(m.type()) && !m.text().includes("GL Driver Message")) console.log(`  page ${m.type()}: ${m.text().slice(0, 300)}`); });
  await page.goto(origin);
  await page.evaluate(async ({ id, files, name }) => (await import("/page.js")).show(id, files, name), { id, files, name });
  await page.mouse.move(size.width / 2, size.height / 2);
  await settle(page);
  const seen = await page.evaluate(() => { const c = document.querySelector("canvas"); return { width: innerWidth, height: innerHeight, canvas: [c.width, c.height] }; });
  console.log(`${id} ${label} window ${JSON.stringify(seen)}`);
  if (Math.abs(seen.canvas[0] - seen.width * 2) > 2 || seen.width !== size.width) throw new Error(`${id} isn't drawn at two pixels to a point: ${JSON.stringify(seen)}`);
  return { browser, page, errors };
}

async function picture(page, file, ink) {
  const png = await page.screenshot();
  const colours = await page.evaluate(async data => {
    const img = new Image();
    img.src = "data:image/png;base64," + data;
    await img.decode();
    const c = new OffscreenCanvas(img.width, img.height), ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const px = new Uint32Array(ctx.getImageData(0, 0, c.width, c.height).data.buffer);
    return new Set(px).size;
  }, png.toString("base64"));
  if (colours < 16) throw new Error(`${file} is blank (${colours} colours)`);
  writeFileSync(join(out, file), png);
  console.log(`${file} ${colours} colours`);
  if (ink) await inkOnLine(page, file, png, ink);
}

// What a stroke drawn along one line has to look like: in `box` all the dark ink lies on the height `y`, from the first of `x` to the
// last (a hand's first few points come before the editor takes it for a stroke). Ink anywhere else is a place the pointer never was.
async function inkOnLine(page, file, png, { box: [x0, y0, x1, y1], y, x }) {
  const found = await page.evaluate(async ([data, box]) => {
    const img = new Image();
    img.src = "data:image/png;base64," + data;
    await img.decode();
    const c = new OffscreenCanvas(img.width, img.height), ctx = c.getContext("2d"), k = img.width / innerWidth;
    ctx.drawImage(img, 0, 0);
    const [x0, y0, x1, y1] = box.map(v => Math.round(v * k)), px = ctx.getImageData(x0, y0, x1 - x0, y1 - y0).data;
    let n = 0, left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
    for (let i = 0; i < px.length; i += 4) if (px[i] + px[i + 1] + px[i + 2] < 240) {
      const at = [(x0 + (i / 4) % (x1 - x0)) / k, (y0 + Math.floor(i / 4 / (x1 - x0))) / k];
      n++; left = Math.min(left, at[0]); right = Math.max(right, at[0]); top = Math.min(top, at[1]); bottom = Math.max(bottom, at[1]);
    }
    return { n, left, right, top, bottom };
  }, [png.toString("base64"), [x0, y0, x1, y1]]);
  console.log(`${file} ink ${JSON.stringify(found)}`);
  if (found.n === 0) throw new Error("the stroke left no ink");
  if (found.top < y - 2 || found.bottom > y + 2) throw new Error(`the stroke was drawn at the height ${y} and its ink reaches from ${found.top} to ${found.bottom}`);
  if (found.left < x[0] - 2 || found.left > x[0] + 30 || Math.abs(found.right - x[1]) > 4) throw new Error(`the stroke went from ${x[0]} to ${x[1]} and its ink from ${found.left} to ${found.right}`);
}

// The names of what shows. The first question only turns them on; the next frame has them, so it is asked again.
async function shown(page, query) {
  for (let i = 0; ; i++) {
    const said = await page.evaluate(async ([id, query]) => {
      try { return (await globalThis[id].request("ui.inspect", { query, limit: 40 })).widgets ?? []; } catch (e) { return String(e?.message ?? e); }
    }, [id, query]);
    if (typeof said !== "string") return said;
    if (i === 8 || !said.includes("draw a frame")) throw new Error(said);
    await page.mouse.move(600 + i, 12);
    await settle(page);
  }
}

async function step(page, size, s, base) {
  if (s.wait) await page.waitForTimeout(s.wait * 1000);
  if (s.clock) await page.evaluate(() => {
    const late = globalThis.lateFrames = [];
    let last = performance.now();
    const start = last;
    const tick = () => { const at = performance.now(); if (at - last > 100) late.push([Math.round(last - start), Math.round(at - last)]); last = at; globalThis.lateFrames === late && requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  if (s.at) {
    const found = (await shown(page, s.at)).filter(w => w.label === s.at && Array.isArray(w.rect))[s.nth ?? 0];
    if (!found) throw new Error(`${s.at} does not show`);
    const [x0, y0, x1, y1] = found.rect;
    return step(page, size, s.drag ? { x: x0 + (x1 - x0) * 0.2, y: (y0 + y1) / 2, drag: (x1 - x0) * 0.5 } : { x: (x0 + x1) / 2, y: (y0 + y1) / 2 }, base);
  }
  if (s.gone) {
    for (const name of s.gone) if ((await shown(page, name)).some(w => w.label === name)) throw new Error(`${name} is still offered`);
    return;
  }
  if (s.save) {
    await page.evaluate(() => {
      globalThis.saved = globalThis.mossPanel.save("pdf").then(({ bytes }) => {
        let text = ""; for (const b of bytes) text += String.fromCharCode(b);
        return btoa(text);
      });
      globalThis.saved.catch(() => {});
    });
    // What the editor asks before it saves is answered with the mouse, after as long as `wait` says (in seconds).
    if (s.save.then) {
      await settle(page);
      if (s.save.wait) await page.waitForTimeout(s.save.wait * 1000);
      if (!await page.evaluate(() => globalThis.mossPanel.dirty)) throw new Error("the document reads as saved while the question is open");
      await step(page, size, s.save.then, base);
    }
    if (s.save.closed) {
      const said = await page.evaluate(() => globalThis.saved.then(() => "saved", e => e.message));
      if (said !== s.save.closed) throw new Error(`a question closed without saving says: ${said}`);
      if (!await page.evaluate(() => globalThis.mossPanel.dirty)) throw new Error("the document reads as saved though nothing was");
      return;
    }
    const bytes = Buffer.from(await page.evaluate(() => globalThis.saved), "base64");
    if (bytes.subarray(0, 5).toString() !== "%PDF-") throw new Error("what was saved is no PDF");
    if (!await page.evaluate(() => globalThis.mossPanel.dirty)) throw new Error("the document reads as saved before its file is written");
    writeFileSync(join(out, `${base}.pdf`), bytes);
    console.log(`${base}.pdf saved, ${bytes.length} bytes${s.save.wait ? `, ${s.save.wait} s after the question opened` : ""}`);
    await page.evaluate(async () => { await globalThis.mossPanel.saved(globalThis.mossPanel.name); });
    if (await page.evaluate(() => globalThis.mossPanel.dirty)) throw new Error("the document still reads as unsaved after its file is written");
    // The file that was saved, opened again.
    if (s.save.again) {
      const opened = await page.evaluate(async data => globalThis.mossPanel.open("Saved.pdf", Uint8Array.from(atob(data), c => c.charCodeAt(0)), true), bytes.toString("base64"));
      if (!opened.opened) throw new Error(`the saved file does not open: ${opened.reason}`);
      // Listed is not yet shown: the picture waits until the editor names it as the document it shows.
      const from = Date.now();
      let state;
      do {
        await page.mouse.move(600 + (Date.now() % 7), 12);
        await settle(page);
        state = await page.evaluate(async id => {
          const said = await globalThis[id].request("ui.state");
          return { shown: said?.active?.doc ?? null, listed: said?.documents?.length ?? 0 };
        }, id);
      } while (state.shown === null && Date.now() - from < 15_000);
      if (state.shown === null) throw new Error(`the saved file is listed (${state.listed}) and never shown`);
      console.log(`${base} opened again, shown after ${Date.now() - from} ms`);
      await settle(page);
    }
    return;
  }
  if (s.key) await page.keyboard.press(s.key);
  else if (s.type) await page.keyboard.type(s.type);
  else if (s.press) await page.locator(s.press).click({ button: s.button ?? "left" });
  else if (s.ask) await page.evaluate(([id, [method, params]]) => globalThis[id].request(method, params), [id, s.ask]);
  else if (s.run) await page.evaluate(([id, [command, params]]) => {
    const editor = globalThis[id];
    return editor.execute ? editor.execute(command, params) : editor.command(command, JSON.stringify(params));
  }, [id, s.run]);
  else if (s.file) {
    const data = await page.evaluate(async ([id, [command, params]]) => {
      const editor = globalThis[id];
      const said = await (editor.execute ? editor.execute(command, params) : editor.command(command, JSON.stringify(params)));
      const answer = typeof said === "string" ? JSON.parse(said) : said;
      return answer?.base64 ?? answer?.result?.base64 ?? null;
    }, [id, s.file]);
    if (typeof data !== "string") throw new Error(`${s.file[0]} gave no file`);
    const bytes = Buffer.from(data, "base64");
    writeFileSync(join(out, `${base}.pdf`), bytes);
    console.log(`${base}.pdf ${bytes.length} bytes`);
  } else {
    const at = s.from === "middle" ? { x: size.width / 2 + s.x, y: size.height / 2 + s.y } : { x: s.x < 0 ? size.width + s.x : s.x, y: s.y < 0 ? size.height + s.y : s.y };
    if (s.hover) await page.mouse.move(at.x, at.y);
    else if (s.drag) {
      // A frame between the press, the way and the end, as a hand has them.
      await page.mouse.move(at.x, at.y);
      await page.mouse.down();
      await settle(page);
      await page.mouse.move(at.x + s.drag / 2, at.y, { steps: 4 });
      await settle(page);
      await page.mouse.move(at.x + s.drag, at.y, { steps: 4 });
      await settle(page);
      await page.mouse.up();
      console.log(`  pointer over the dragged place: ${await page.evaluate(() => getComputedStyle(document.querySelector("canvas")).cursor)}`);
    }
    else await page.mouse[s.double ? "dblclick" : "click"](at.x, at.y, { button: s.button ?? "left" });
  }
  await settle(page);
  if (s.clock) {
    await page.waitForTimeout(s.clock * 1000);
    const late = await page.evaluate(() => { const l = globalThis.lateFrames; globalThis.lateFrames = undefined; return l; });
    console.log(`${base} stood still (ms after the step, ms long): ${JSON.stringify(late)}; longest ${Math.max(0, ...late.map(l => l[1]))}`);
  }
}

// Every scene starts from a freshly opened document: what one opened never shows in the next.
async function quietShots() {
  const sizes = { wide: { width: 1286, height: 698 }, panel: { width: 470, height: 698 } };
  const jobs = ["light", "dark"].flatMap(theme => Object.entries(sizes).flatMap(([width, size]) =>
    [{ name: "", steps: [] }, ...scenes].filter(s => (only.length === 0 || only.includes(s.name)) && (!s.sizes || s.sizes.includes(width)) && (!s.themes || s.themes.includes(theme))).map(scene => ({ theme, width, size, scene }))));
  // One at a time: a runner draws in software, and an editor sharing it is too slow to open its document.
  for (const { theme, width, size, scene } of jobs) {
    const { browser, page, errors } = await open(theme, size, scene);
    page.setDefaultTimeout(45000);
    try {
      const base = [id, width, scene.name, theme, label].filter(Boolean).join("-");
      for (const s of scene.steps) await step(page, size, s, base);
      // The page it is laid beside has no pointer on it.
      if (!scene.steps.at(-1)?.hover) { await page.mouse.move(size.width / 2, 12); await settle(page); }
      await picture(page, base + ".png", scene.ink);
    } catch (e) {
      failed.push(`${width} ${scene.name || "at rest"} ${theme}: ${String(e?.message ?? e).split("\n")[0]}`);
    }
    if (errors.length) failed.push(`${width} ${scene.name} ${theme}: ${errors.join("; ")}`);
    await browser.close();
  }
}

const failed = [];
const quiet = JSON.parse(readFileSync(new URL("../../vendor/craft/quiet/editors.json", import.meta.url), "utf8")).includes(id);
try {
  if (quiet) await quietShots();
  else for (const theme of ["light", "dark"]) {
    for (const [width, size] of [["wide", ["vectorcraft", "wordcraft", "deckcraft", "filmcraft", "effectcraft"].includes(id) ? { width: 1720, height: 1000 } : { width: 1240, height: 800 }], ["panel", { width: 460, height: 800 }]]) {
      const { browser, page, errors } = await open(theme, size);
      await picture(page, `${id}-${width}-${theme}-${label}.png`);
      if (width === "wide") for (const scene of scenes) {
        for (const step of scene.steps) {
          if (step.only && step.only !== label) continue;
          if (step.key) await page.keyboard.press(step.key);
          else await page.mouse[step.double ? "dblclick" : "click"](step.x, step.y, { button: step.button ?? "left" });
          await settle(page);
        }
        await picture(page, `${id}-${scene.name}-${theme}-${label}.png`);
        for (let i = 0; i < 3; i++) await page.keyboard.press("Escape");
        await settle(page);
      }
      if (errors.length) throw new Error(`${id} ${label} ${theme}: ${errors.join("; ")}`);
      await browser.close();
    }
  }
} finally {
  server.close();
}
if (failed.length) throw new Error(`${id} ${label}:\n${failed.join("\n")}`);
