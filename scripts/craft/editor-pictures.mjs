// Exercise the staged web build as a page host. Only the editor canvas is in the pictures.
import { once } from "node:events";
import { createReadStream, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, resolve, sep } from "node:path";
import { strict as assert } from "node:assert";

const id = process.env.EDITOR_ID;
const out = join(process.env.RUNNER_TEMP, "pictures");
const dist = join(process.env.RUNNER_TEMP, "out", `craft-${id}-web`);
const { chromium } = createRequire(join(out, "package.json"))("playwright");
const files = JSON.parse(readFileSync(join(dist, "moss-editor.json"), "utf8"));
const width = id === "photocraft" ? 470 : 1286;
const height = 698;
// Serve the large wasm files as streams, outside the browser automation channel.
const server = createServer((request, response) => {
  const headers = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" };
  const route = new URL(request.url, "http://127.0.0.1").pathname;
  if (route === "/") {
    response.writeHead(200, { ...headers, "Content-Type": "text/html" });
    return response.end(`<!doctype html><style>body{margin:0}canvas{display:block;width:${width}px;height:${height}px;outline:none}</style>
      <canvas id="${id}_canvas" data-host="page" data-chrome="none" data-author="Reader" tabindex="0"></canvas>`);
  }
  const path = resolve(dist, route.slice(1));
  const stat = path.startsWith(dist + sep) && statSync(path, { throwIfNoEntry: false });
  if (!stat || !stat.isFile()) return response.writeHead(404, headers).end();
  const mime = { ".wasm": "application/wasm", ".js": "text/javascript", ".json": "application/json", ".ttf": "font/ttf" };
  response.writeHead(200, { ...headers, "Content-Type": mime[extname(path)] ?? "application/octet-stream", "Content-Length": stat.size });
  createReadStream(path).on("error", () => response.destroy()).pipe(response);
});
let browser;
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  for (const appearance of ["light", "dark"]) {
    const theme = readFileSync(new URL(`./fixtures/moss-theme-${appearance}.json`, import.meta.url), "utf8");
    browser = await chromium.launch({ args: ["--force-device-scale-factor=2", "--window-size=1512,949"] });
    const page = await browser.newPage({ viewport: null, colorScheme: appearance, locale: "en-US" });
    await page.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.goto(origin);
    await page.evaluate(async ({ id, files }) => {
      const canvas = document.querySelector("canvas");
      canvas.addEventListener(id + ":ready", () => { canvas.dataset.ready = "yes"; });
      const mod = await import("/" + files.glue);
      await mod.default({ module_or_path: new URL(files.wasm, location.href).href });
    }, { id, files });
    await page.locator("canvas[data-ready=yes]").waitFor({ timeout: 120000 });
    await page.evaluate(({ id, theme, appearance }) => {
      document.querySelector("canvas").dispatchEvent(new CustomEvent(id + ":theme", { detail: { theme, appearance } }));
    }, { id, theme, appearance });
    const run = (command, params = {}) => page.evaluate(async ({ id, command, params }) => {
      const api = globalThis[id];
      const raw = await (api.execute ? api.execute(command, params) : api.command(command, JSON.stringify(params)));
      const reply = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (reply?.ok === false) throw new Error(command + " failed");
      return reply?.result ?? reply;
    }, { id, command, params });
    const paint = () => page.evaluate(async () => {
      for (let i = 0; i < 10; i++) await new Promise(requestAnimationFrame);
    });
    if (id === "photocraft") {
      await run("file.new", { width: 1040, height: 586, background: "white" });
      await paint();
      for (const x of [150, 392]) {
        await page.mouse.click(x, height - 85);
        await paint();
      }
      await page.mouse.move(0, 0);
    } else if (id === "wordcraft") {
      await run("file.new");
      await run("document.setText", { text: "Meet at the trailhead at nine." });
      await run("select.text", { text: "nine" });
      const { id: parent } = await run("review.newComment", { author: "Review Bot", text: "Morning or evening?" });
      await run("review.reply", { id: parent, text: "Morning." });
      const comments = await run("review.comments");
      assert.deepEqual(comments.map(c => c.author), ["Review Bot", "Reader"]);
      await run("view.commentsPane", { value: true });
    } else {
      await run("range.setValues", { range: "A1", values: [["Trips", 34], ["Returns", 17]] });
      await run("home.fontName", { range: "A2:B2", name: "Inter" });
      const { base64 } = await run("file.exportPdf");
      const pdf = Buffer.from(base64, "base64");
      for (const face of ["Carlito-Regular", "Inter-Regular"]) assert(pdf.includes("/BaseFont /" + face));
    }
    await paint();
    // The canvas is fixed in the viewport. Check both frames, then capture its pixels without
    // scrolling the editor, which can move the selection and send a new focus event.
    const clip = { x: 0, y: 0, width, height };
    const frames = await page.evaluate(async () => {
      await document.fonts.ready;
      const bounds = [];
      for (let frame = 0; frame < 2; frame++) {
        await new Promise(requestAnimationFrame);
        const { x, y, width, height } = document.querySelector("canvas").getBoundingClientRect();
        bounds.push({ x, y, width, height });
      }
      return bounds;
    });
    assert.deepEqual(frames, [clip, clip]);
    const image = await page.screenshot({ clip, path: join(out, `${id}-${appearance}.png`) });
    assert.equal(image.readUInt32BE(16), 2 * width);
    assert.equal(image.readUInt32BE(20), 2 * height);
    console.log(id, appearance, image.length, "bytes");
    if (id === "photocraft") {
      // Give the new picture a layered file, then use Photo's own Save.
      // Only a named app.save answers the panel's request for bytes.
      await page.evaluate(() => {
        const canvas = document.querySelector("canvas");
        canvas.addEventListener("photocraft:save", e => {
          const bytes = new Uint8Array(e.detail.bytes);
          canvas.dataset[e.detail.id === "asked" ? "asked" : "interactive"] =
            String.fromCharCode(...bytes.slice(0, 4));
        });
      });
      const ask = () => page.evaluate(() => window.photocraft.request("app.save", { path: "写真.psd" }));
      const dirty = async () => {
        const session = await run("session.inspect");
        return session.documents[session.active].dirty;
      };
      await ask();
      assert.equal(await page.locator("canvas").getAttribute("data-asked"), "8BPS");
      await run("image.adjustments.invert");
      assert.equal(await dirty(), true);
      await page.locator("canvas").focus();
      await page.keyboard.press("Control+s");
      await page.waitForFunction(() => document.querySelector("canvas").dataset.interactive === "8BPS");
      assert.equal(await dirty(), true, "the page did not store the interactive save");
      // A copy the panel asks for: its bytes come as asked for, and the document is as unsaved as it was, under its own name.
      const standing = async () => { const s = await run("session.inspect"), d = s.documents[s.active]; return [d.name, d.path, d.dirty]; };
      const before = await standing();
      const copied = await page.evaluate(async () => {
        const canvas = document.querySelector("canvas");
        delete canvas.dataset.asked;
        const reply = await window.photocraft.request("file.saveCopy", { path: "控え.psd" });
        return [canvas.dataset.asked, (reply.result ?? reply).path];
      });
      assert.deepEqual(copied, ["8BPS", "控え.psd"]);
      assert.deepEqual(await standing(), before);
      await ask();
      assert.equal(await dirty(), false, "the panel can still collect the edited document");
      console.log("Photo kept the interactive save unsaved until the panel collected it");
    }
    if (id === "gridcraft") {
      // Office serializes the workbook, writes it, then sends :saved with the actual name.
      // A refused write has no receipt. Changes can arrive before a successful one.
      const active = () => page.evaluate(async () => {
        const reply = await window.gridcraft.request("window.list", {});
        const list = reply.result ?? reply;
        return (list.windows ?? list).find(w => w.active);
      });
      const confirm = async name => {
        await page.evaluate(name => document.querySelector("canvas").dispatchEvent(
          new CustomEvent("gridcraft:saved", { detail: { name } })), name);
        await paint();
      };
      await page.evaluate(() => {
        const canvas = document.querySelector("canvas");
        canvas.addEventListener("gridcraft:save", e => {
          canvas.dataset.file = e.detail.name;
          canvas.dataset.signature = String(new Uint8Array(e.detail.bytes).slice(0, 4));
        });
        canvas.addEventListener("gridcraft:dirty", e => { canvas.dataset.dirty = String(e.detail.dirty); });
      });
      await run("file.save");
      await paint();
      const file = await page.locator("canvas").getAttribute("data-file");
      assert.match(file, /\.xlsx$/i);
      assert.equal(await page.locator("canvas").getAttribute("data-signature"), "80,75,3,4");
      assert.equal((await active()).dirty, true, "handing bytes to the page is not a disk write");
      await run("cell.set", { cell: "C1", input: "73" });
      await confirm("歩行.xlsx");
      assert.equal((await active()).dirty, true, "the newer edit still needs saving");
      assert.equal(await page.locator("canvas").getAttribute("data-dirty"), "true");
      await run("edit.undo");
      assert.equal((await active()).dirty, false, "Undo reached the version the page stored");
      await run("edit.redo");
      assert.equal((await active()).dirty, true);
      await run("file.save");
      await run("file.new");
      await run("cell.set", { cell: "A1", input: "19" });
      const other = await active();
      await confirm("歩行.xlsx");
      assert.deepEqual(await active(), other, "a receipt for the first workbook must leave the second alone");
      assert.equal(other.dirty, true);
      console.log("Sheets kept unsaved edits through a delayed write and a window change");
    }
    await browser.close();
    browser = undefined;
  }
} finally {
  server.close();
  await browser?.close();
}
