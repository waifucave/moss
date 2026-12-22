// `/_x/<plugin id>/<name>/…`: a plugin's pinned download (the manifest's `downloads`), served on its own layer's origin
// from the engine's folder for the hash its view pins now, by `/_p/`'s types (never HTML), streamed, with the layer's
// headers. Everything is a temp folder laid out as the engine lays it out.
import { beforeAll, describe, expect, mock, test } from "bun:test";
import { closeSync, mkdirSync, mkdtempSync, openSync, realpathSync, symlinkSync, writeFileSync, ftruncateSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { downloadFile } from "../src/main/ui/files";
import { readUiPlugins } from "../src/main/ui/model";

mock.module("electron", () => ({ app: {}, ipcMain: {}, protocol: {}, webFrameMain: {}, BrowserWindow: class {} }));

let handler: (request: Request) => Response | Promise<Response>;
const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "moss-download-route-")));
const OLD = "1".repeat(64);
const NOW = "2".repeat(64);
const folderOf = (id: string, name: string, sha: string) => join(dir, "run", "plugin-downloads", id, name, sha, "files");

function place(id: string, name: string, sha: string, files: Record<string, string>): string {
  const base = folderOf(id, name, sha);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(base, rel, ".."), { recursive: true });
    writeFileSync(join(base, rel), text);
  }
  return base;
}
const plugin = (id: string, downloads: { name: string; sha256: string; folder: string }[]) => ({ id, topId: id, layer: id, assetBase: dir, isBot: false, themes: [], entries: [], css: [], dataFiles: [], downloads });

beforeAll(async () => {
  place("office", "editor", NOW, { "index.js": "export {}", "app.wasm": "\0asm", "style.css": "a{}", "data/conf.json": "{}", "font.woff2": "w", "snippets/eframe-x/inline0.js": "export const y = 2;", "page.html": "<p>", "tool.exe": "MZ", "noext": "x" });
  place("office", "editor", OLD, { "old.js": "old" });
  // The view pins NOW for `sheet`, whose folder isn't placed yet; OLD is still on disk.
  place("office", "sheet", OLD, { "index.js": "old" });
  writeFileSync(join(dir, "outside.js"), "outside");
  symlinkSync(join(dir, "outside.js"), join(folderOf("office", "editor", NOW), "link.js"));
  // A file past `/_p/`'s in-memory size and the data route's cap: sparse, so nothing is written to disk.
  const fd = openSync(join(folderOf("office", "editor", NOW), "big.wasm"), "w");
  ftruncateSync(fd, 130 * 1024 * 1024);
  closeSync(fd);
  // The office plugin as the core's view hands it over (`plugin.ui`), read the way the app reads every view.
  const [office] = readUiPlugins([{
    pluginId: "office", name: "Office", treeHash: `sha256:${"3".repeat(64)}`, layer: "office", assetBase: dir, ui: [], themes: [], locales: [], bots: "all",
    downloads: [{ name: "editor", sha256: NOW, folder: folderOf("office", "editor", NOW) }, { name: "sheet", sha256: NOW, folder: folderOf("office", "sheet", NOW) }, { name: "stale", sha256: NOW, folder: folderOf("office", "editor", OLD) }],
  }]);
  if (office?.downloads?.length !== 3) throw new Error("the view's downloads didn't reach the app's plugin");
  const registry = [
    office,
    plugin("notes", []),
  ];
  const { installUiSession } = await import("../src/main/ui/electron");
  const ses = { protocol: { handle: (scheme: string, h: typeof handler) => { if (scheme === "moss-plugin") handler = h; } }, webRequest: { onBeforeRequest: () => {}, onHeadersReceived: () => {} } };
  installUiSession(ses as never, { registry } as never, { core: dir, layer: dir }, () => {}, {} as never);
});

const get = async (layer: string, path: string) => handler(new Request(`moss-plugin://${layer}/_x/${path}`));

describe("a plugin's download on /_x/", () => {
  test("a range is served as 206 with Content-Range, and one past the end is 416", async () => {
    const r = await handler(new Request("moss-plugin://office/_x/office/editor/index.js", { headers: { range: "bytes=0-5" } }));
    const body = await r.text();
    console.log(`evidence: Range bytes=0-5 on /_x/: ${r.status} ${r.headers.get("content-range")} "${body}"`);
    expect(r.status).toBe(206);
    expect(r.headers.get("content-range")).toBe("bytes 0-5/9");
    expect(r.headers.get("accept-ranges")).toBe("bytes");
    expect(body).toBe("export");
    const past = await handler(new Request("moss-plugin://office/_x/office/editor/index.js", { headers: { range: "bytes=100-" } }));
    console.log(`evidence: Range past the end on /_x/: ${past.status} ${past.headers.get("content-range")}`);
    expect(past.status).toBe(416);
    expect(past.headers.get("content-range")).toBe("bytes */9");
    expect((await get("office", "office/editor/index.js")).status).toBe(200);
  });

  test("its own layer gets its files, with /_p/'s types and the layer's headers, never cached", async () => {
    for (const [p, type] of [["index.js", "text/javascript"], ["app.wasm", "application/wasm"], ["style.css", "text/css"], ["data/conf.json", "application/json"], ["font.woff2", "font/woff2"], ["snippets/eframe-x/inline0.js", "text/javascript"]] as const) {
      const r = await get("office", `office/editor/${p}`);
      expect([p, r.status]).toEqual([p, 200]);
      expect(r.headers.get("content-type") ?? "").toContain(type);
      expect(r.headers.get("cache-control")).toBe("no-store");
      expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    }
    expect(await (await get("office", "office/editor/index.js")).text()).toBe("export {}");
    console.log(`evidence: own layer served index.js 200 as ${(await get("office", "office/editor/index.js")).headers.get("content-type")}`);
  });

  test("another platform's download (left out of this environment's view by the engine) is refused", async () => {
    // The engine's view names only this computer's downloads; a page asking for another's by name gets nothing.
    const r = await get("office", "office/mac-only/index.js");
    console.log(`evidence: another platform's download name on /_x/: ${r.status}`);
    expect(r.status).toBe(403);
  });

  test("another layer, or a name the plugin doesn't have, is refused", async () => {
    const other = await get("notes", "office/editor/index.js");
    console.log(`evidence: another layer asking for office's download: ${other.status}`);
    expect(other.status).toBe(403);
    expect((await get("moss", "office/editor/index.js")).status).toBe(403);
    expect((await get("office", "office/nope/index.js")).status).toBe(403);
    expect((await get("notes", "notes/editor/index.js")).status).toBe(403);
  });

  test("only the folder of the hash pinned now: a stale hash's files are never served", async () => {
    expect((await get("office", "office/editor/old.js")).status).toBe(404);
    // Pinned NOW, placed only for OLD: nothing yet.
    const sheet = await get("office", "office/sheet/index.js");
    console.log(`evidence: stale hash on disk, new pin not placed: ${sheet.status}`);
    expect(sheet.status).toBe(404);
    // A view whose folder isn't the one for its pinned hash is refused outright.
    expect((await get("office", "office/stale/old.js")).status).toBe(403);
    expect(downloadFile({ downloads: [{ name: "x", sha256: NOW, folder: folderOf("office", "x", OLD) }] }, "x", "a.js")).toBe("forbidden");
  });

  test("HTML and any other kind are refused; traversal and a link out are not served", async () => {
    const html = await get("office", "office/editor/page.html");
    console.log(`evidence: .html in a download: ${html.status}`);
    expect(html.status).toBe(403);
    for (const p of ["tool.exe", "noext"]) expect([p, (await get("office", `office/editor/${p}`)).status]).toEqual([p, 403]);
    for (const p of ["../../" + OLD + "/files/old.js", "%2e%2e/%2e%2e/" + OLD + "/files/old.js", "data//conf.json", "link.js", "data%2F..%2F..%2Fx.js"]) {
      const s = (await get("office", `office/editor/${p}`)).status;
      expect([p, s === 403 || s === 404]).toEqual([p, true]);
    }
  });

  test("a large file is streamed, not read whole", async () => {
    const r = await get("office", "office/editor/big.wasm");
    expect(r.status).toBe(200);
    expect(r.headers.get("content-length")).toBe(String(130 * 1024 * 1024));
    expect(r.headers.get("content-type")).toBe("application/wasm");
    const reader = r.body!.getReader();
    const first = await reader.read();
    console.log(`evidence: 130 MiB wasm answered 200, content-length ${r.headers.get("content-length")}, first chunk ${first.value?.byteLength} bytes`);
    expect(first.done).toBe(false);
    expect(first.value!.byteLength).toBeLessThan(130 * 1024 * 1024);
    await reader.cancel();
  });
});
