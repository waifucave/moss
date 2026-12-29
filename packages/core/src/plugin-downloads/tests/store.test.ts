// A plugin's pinned downloads in the engine (`PluginDownloads`, `downloadsApi`): fetched from a local server on 127.0.0.1
// behind an https name (the fetch's test seam), checked against the pinned size and SHA-256 before anything is unpacked,
// placed whole or not at all under a temp home's `run/plugin-downloads/`, and reached only by the plugin that names it.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { deflateRawSync } from "node:zlib";
import type { Download } from "@waifucave/moss-plugin-sdk";
import { tgz } from "../../registry/indexes/tests/tar-fixture";
import { downloadsApi, programDownloadFolders } from "../api";
import { DOWNLOAD_STAMP, downloadFolder, downloadsTmp, pluginDownloadsFolder } from "../paths";
import { declaredDownloadNames, PluginDownloads } from "../store";
import { unpackDownload, UnpackRefused } from "../unpack";
import { streamDownload } from "../fetch";
import { uiPluginViews } from "../../plugin-host/ui";
import { hostProcessFence } from "../../plugin-host/daemon-host";
import { UiPluginView } from "@waifucave/moss-protocol";

const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

/** A zip made on Unix; `deflate` entries are compressed. A `mode` of 0o120777 marks a link. */
function zipOf(entries: { name: string; data?: string | Uint8Array; mode?: number; deflate?: boolean; dos?: boolean }[]): Uint8Array {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name);
    const data = Buffer.from(e.data ?? "");
    const stored = e.deflate === true ? deflateRawSync(data) : data;
    const crc = Bun.hash.crc32(data) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(e.deflate === true ? 8 : 0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(stored.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, stored);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(e.dos === true ? 20 : (3 << 8) | 20, 4); // made on Unix (its modes recorded), or on DOS (none)
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(e.deflate === true ? 8 : 0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(stored.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    const mode = e.mode ?? (e.name.endsWith("/") ? 0o40755 : 0o100644);
    central.writeUInt32LE(e.dos === true ? 0 : (mode << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + stored.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, cd, end]));
}

// The local server: each path answers its bytes; `/slow/…` waits for a release before its body; `/r/…` redirects to
// another host; `/stream/…` sends a file's bytes with no length header.
const files = new Map<string, Uint8Array>();
const hits = new Map<string, number>();
let release: (() => void) | undefined;
let gate: Promise<void> | undefined;
let server: ReturnType<typeof Bun.serve>;
beforeAll(() => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname;
      hits.set(path, (hits.get(path) ?? 0) + 1);
      if (path.startsWith("/r/")) return new Response(null, { status: 302, headers: { location: `https://cdn.test/${path.slice(3)}` } });
      if (path.startsWith("/slow/") && gate !== undefined) await gate;
      // `/stream/…`: the same bytes with no length header, so only the bytes themselves can say too many or too few.
      const body = files.get(path.startsWith("/stream/") ? path.slice("/stream".length) : path);
      if (body === undefined) return new Response("no", { status: 404 });
      if (path.startsWith("/stream/")) return new Response(new ReadableStream({ start(c) { c.enqueue(body); c.close(); } }));
      return new Response(Buffer.from(body), { headers: { "content-type": "application/octet-stream" } });
    },
  });
});
afterAll(() => server.stop(true));

/** The seam: `https://dl.test/…` and `https://cdn.test/…` reach the local server. */
const platform = (url: string, init: RequestInit) => fetch(url.replace(/^https:\/\/(dl|cdn)\.test/, `http://127.0.0.1:${server.port}`), init);
const homeOf = () => realpathSync(mkdtempSync(join(tmpdir(), "moss-downloads-")));
const store = (home: string) => new PluginDownloads({ home, platform });
const decl = (path: string, bytes: Uint8Array, over: Partial<Download> = {}): Download => ({ url: `https://dl.test${path}`, sha256: sha(bytes), size: bytes.byteLength, unpack: "zip", ...over });
const failure = async (p: Promise<unknown>): Promise<string> => p.then(() => "resolved", (e: Error) => e.message);
const tmpEmpty = (home: string) => !existsSync(downloadsTmp(home)) || readdirSync(downloadsTmp(home)).length === 0;

const EDITOR = zipOf([{ name: "dist/" }, { name: "dist/index.js", data: "export const x = 1;\n", deflate: true }, { name: "dist/app.wasm", data: "\0asm" }, { name: "README.md", data: "hi" }]);
files.set("/editor.zip", EDITOR);

describe("a fetch", () => {
  test("a carried archive uses the ordinary stamp offline and a missing copy falls back to fetch", async () => {
    const home = homeOf();
    const d = decl("/editor.zip", EDITOR);
    const s = new PluginDownloads({ home, carriedPreview: home, platform });
    expect((await s.prepare("preview", "baguette", d)).state).toBe("absent");
    const file = join(home, d.sha256 + ".tar.gz");
    writeFileSync(file, EDITOR);
    expect((await s.prepare("other", "baguette", d)).state).toBe("absent");
    expect((await s.prepare("preview", "baguette", { ...d, url: "https://dl.test/not-on-server" })).state).toBe("ready");
    expect(store(home).ready("preview", "baguette", d)).toBe(true);
    await s.forget("preview");
    writeFileSync(file, Buffer.alloc(d.size));
    expect(await s.prepare("preview", "baguette", d)).toMatchObject({ state: "failed", error: expect.stringContaining("SHA-256") });
    expect(s.ready("preview", "baguette", d)).toBe(false);
    await s.fetch("preview", "baguette", d);
    expect(s.ready("preview", "baguette", d)).toBe(true);
    rmSync(home, { recursive: true, force: true });
  });

  test("a ready fetch: absent, fetching with bytes so far, ready with its base; its files and stamp are in place", async () => {
    const home = homeOf();
    const s = store(home);
    const big = zipOf([{ name: "big.bin", data: "x".repeat(200_000) }]);
    files.set("/slow/big.zip", big);
    const d = decl("/slow/big.zip", big);
    gate = new Promise((r) => { release = r; });
    expect(s.status("office", "editor", d)).toEqual({ state: "absent", size: big.byteLength });
    const p = s.fetch("office", "editor", d);
    await Bun.sleep(30);
    const during = s.status("office", "editor", d);
    expect(during.state).toBe("fetching");
    expect(during.size).toBe(big.byteLength);
    release?.();
    gate = undefined;
    expect(await p).toEqual({ base: "/_x/office/editor/" });
    expect(s.status("office", "editor", d)).toEqual({ state: "ready", size: big.byteLength, base: "/_x/office/editor/" });
    const dir = downloadFolder(home, "office", "editor", d.sha256);
    expect(readFileSync(join(dir, "files", "big.bin"), "utf8").length).toBe(200_000);
    const stamp = JSON.parse(readFileSync(join(dir, DOWNLOAD_STAMP), "utf8")) as { sha256: string; files: unknown; mtimes: Record<string, number> };
    expect([stamp.sha256, stamp.files]).toEqual([d.sha256, [{ path: "big.bin", size: 200_000 }]]);
    // Each file's time as placed, for a program in it to be started only while it is still the file checked.
    expect(stamp.mtimes).toEqual({ "big.bin": statSync(join(dir, "files", "big.bin")).mtimeMs });
    expect(tmpEmpty(home)).toBe(true);
    // Read from the disk: a new store (a restart) sees it ready.
    expect(store(home).status("office", "editor", d).state).toBe("ready");
  });

  test("a hash mismatch: failed with why, nothing unpacked, the temp file gone", async () => {
    const home = homeOf();
    const s = store(home);
    const d = decl("/editor.zip", EDITOR, { sha256: "0".repeat(64) });
    const why = await failure(s.fetch("office", "editor", d));
    console.log(`evidence: hash mismatch refused: ${why}`);
    expect(why).toContain("its SHA-256 is");
    expect(why).toContain("nothing was unpacked");
    expect(existsSync(downloadFolder(home, "office", "editor", d.sha256))).toBe(false);
    expect(tmpEmpty(home)).toBe(true);
    expect(s.status("office", "editor", d)).toMatchObject({ state: "failed", error: expect.stringContaining("SHA-256") });
  });

  test("more bytes than its size, or fewer, are refused", async () => {
    const home = homeOf();
    const s = store(home);
    const over = await failure(s.fetch("office", "editor", decl("/editor.zip", EDITOR, { size: EDITOR.byteLength - 10 })));
    const short = await failure(s.fetch("office", "editor", decl("/editor.zip", EDITOR, { size: EDITOR.byteLength + 10 })));
    console.log(`evidence: over-size refused: ${over}; short body refused: ${short}`);
    expect(over).toMatch(/not the \d+ its manifest pins|longer than the \d+ bytes/);
    expect(short).toMatch(/not the \d+ its manifest pins|short of the \d+/);
    // With no length header, the bytes themselves.
    const overStream = await failure(s.fetch("office", "editor", { ...decl("/editor.zip", EDITOR, { size: EDITOR.byteLength - 10 }), url: "https://dl.test/stream/editor.zip" }));
    const shortStream = await failure(s.fetch("office", "editor", { ...decl("/editor.zip", EDITOR, { size: EDITOR.byteLength + 10 }), url: "https://dl.test/stream/editor.zip" }));
    console.log(`evidence: streamed over-size refused: ${overStream}; streamed short body refused: ${shortStream}`);
    expect(overStream).toContain("longer than the");
    expect(shortStream).toContain("ended after");
    expect(tmpEmpty(home)).toBe(true);
    expect(readdirSync(join(pluginDownloadsFolder(home, "office"), "editor")).filter((n) => /^[0-9a-f]{64}$/.test(n))).toEqual([]);
  });

  test("a redirect to another host is followed (on https)", async () => {
    const home = homeOf();
    const d = { ...decl("/editor.zip", EDITOR), url: "https://dl.test/r/editor.zip" };
    expect(await store(home).fetch("office", "editor", d)).toEqual({ base: "/_x/office/editor/" });
  });

  test("two calls share one fetch; a failed one can be fetched again", async () => {
    const home = homeOf();
    const s = store(home);
    const one = zipOf([{ name: "a.js", data: "1" }]);
    files.set("/slow/one.zip", one);
    gate = new Promise((r) => { release = r; });
    const before = hits.get("/slow/one.zip") ?? 0;
    const d = decl("/slow/one.zip", one);
    const a = s.fetch("office", "one", d);
    const b = s.fetch("office", "one", d);
    await Bun.sleep(20);
    release?.();
    gate = undefined;
    expect(await Promise.all([a, b])).toEqual([{ base: "/_x/office/one/" }, { base: "/_x/office/one/" }]);
    expect((hits.get("/slow/one.zip") ?? 0) - before).toBe(1);
    // Retry: missing on the server, then there.
    const later = zipOf([{ name: "b.js", data: "2" }]);
    const dl = decl("/later.zip", later);
    expect(await failure(s.fetch("office", "later", dl))).toContain("404");
    expect(s.status("office", "later", dl).state).toBe("failed");
    files.set("/later.zip", later);
    expect(await s.fetch("office", "later", dl)).toEqual({ base: "/_x/office/later/" });
    expect(s.status("office", "later", dl).state).toBe("ready");
  });

  test("a connection that breaks goes on where it ended, not from the first byte; a server that only gives the whole file is taken from the beginning", async () => {
    for (const parts of [true, false]) {
      const home = homeOf();
      const asked: (string | undefined)[] = [], got: number[] = [];
      const cut = Math.floor(EDITOR.byteLength / 3);
      const breaking = async (_url: string, init: RequestInit): Promise<Response> => {
        const range = new Headers(init.headers).get("range") ?? undefined;
        asked.push(range);
        const from = parts ? Number(/^bytes=(\d+)-$/.exec(range ?? "")?.[1] ?? 0) : 0;
        // Each of the first two answers says its whole length and ends a third further on.
        const end = asked.length > 2 ? EDITOR.byteLength : Math.min(from + cut, EDITOR.byteLength);
        return new Response(new ReadableStream({ start(c) { c.enqueue(EDITOR.slice(from, end)); c.close(); } }), {
          status: from > 0 ? 206 : 200, headers: { "content-length": String(EDITOR.byteLength - from), ...(from > 0 ? { "content-range": `bytes ${from}-${EDITOR.byteLength - 1}/${EDITOR.byteLength}` } : {}) },
        });
      };
      const s = new PluginDownloads({ home, platform: breaking, sleep: async () => { got.push((s.status("office", "editor", decl("/editor.zip", EDITOR)) as { got?: number }).got ?? -1); } });
      expect(await s.fetch("office", "editor", decl("/editor.zip", EDITOR))).toEqual({ base: "/_x/office/editor/" });
      expect(asked).toEqual([undefined, `bytes=${cut}-`, `bytes=${parts ? cut * 2 : cut}-`]);
      expect(got).toEqual([cut, parts ? cut * 2 : cut]);
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("a new version removes the older one of that name; removing the plugin removes its folder", async () => {
    const home = homeOf();
    const s = store(home);
    const v1 = zipOf([{ name: "v.txt", data: "1" }]);
    const v2 = zipOf([{ name: "v.txt", data: "2" }]);
    files.set("/v1.zip", v1);
    files.set("/v2.zip", v2);
    await s.fetch("office", "editor", decl("/v1.zip", v1));
    await s.fetch("office", "editor", decl("/v2.zip", v2));
    const kept = readdirSync(join(pluginDownloadsFolder(home, "office"), "editor")).filter((n) => /^[0-9a-f]{64}$/.test(n));
    expect(kept).toEqual([sha(v2)]);
    expect(s.status("office", "editor", decl("/v1.zip", v1)).state).toBe("absent");
    // A child's removal leaves its parent's downloads (its own are in a folder of its own, `@editor`).
    await s.forget("office/editor");
    expect(s.status("office", "editor", decl("/v2.zip", v2)).state).toBe("ready");
    await s.forget("office");
    expect(existsSync(pluginDownloadsFolder(home, "office"))).toBe(false);
  });

  test("a child of moss keeps its downloads in moss/@<child>/<name>/, apart from its parent's of the same name; removing it removes only its own", async () => {
    const home = homeOf();
    const s = store(home);
    const mine = zipOf([{ name: "who.txt", data: "kid" }]);
    const parents = zipOf([{ name: "who.txt", data: "moss" }]);
    files.set("/kid.zip", mine);
    files.set("/moss.zip", parents);
    expect(await s.fetch("moss/kid", "editor", decl("/kid.zip", mine))).toEqual({ base: "/_x/moss%2Fkid/editor/" });
    await s.fetch("moss", "editor", decl("/moss.zip", parents));
    const root = join(home, "run", "plugin-downloads");
    expect(s.filesFolder("moss/kid", "editor", { sha256: sha(mine) })).toBe(join(root, "moss", "@kid", "editor", sha(mine), "files"));
    expect(readFileSync(join(s.filesFolder("moss/kid", "editor", { sha256: sha(mine) }), "who.txt"), "utf8")).toBe("kid");
    expect(readFileSync(join(s.filesFolder("moss", "editor", { sha256: sha(parents) }), "who.txt"), "utf8")).toBe("moss");
    expect(String(s.read("moss/kid", "editor", decl("/kid.zip", mine), "who.txt", "utf8"))).toBe("kid");
    await s.forget("moss/kid");
    expect(existsSync(join(root, "moss", "@kid"))).toBe(false);
    expect(s.status("moss/kid", "editor", decl("/kid.zip", mine)).state).toBe("absent");
    expect(s.status("moss", "editor", decl("/moss.zip", parents)).state).toBe("ready");
    console.log(`a child of moss: its files at ${relative(root, s.filesFolder("moss/kid", "editor", { sha256: sha(mine) })).split(sep).slice(0, 3).join("/")}/…; after its removal the parent's: ${s.status("moss", "editor", decl("/moss.zip", parents)).state}`);
  });
});

describe("downloads a manifest no longer declares", () => {
  const put = (dir: string, rel: string, body: string) => { const f = join(dir, rel); mkdirSync(join(f, ".."), { recursive: true }); writeFileSync(f, body); };
  const withLog = (home: string) => { const lines: string[] = []; return { s: new PluginDownloads({ home, platform, log: (l) => lines.push(l) }), lines }; };

  test("an undeclared name's folder goes with one log line and its size; a declared name stays; another plugin's folder stays", async () => {
    const home = homeOf();
    const { s, lines } = withLog(home);
    put(pluginDownloadsFolder(home, "vscode"), "editor-old/abc/files/big.bin", "12345678");
    put(pluginDownloadsFolder(home, "vscode"), "editor-new/def/files/ok.bin", "keep");
    put(pluginDownloadsFolder(home, "other"), "editor-old/abc/files/x.bin", "theirs");
    await s.dropUndeclared("vscode", ["editor-new"]);
    expect(existsSync(join(pluginDownloadsFolder(home, "vscode"), "editor-old"))).toBe(false);
    expect(existsSync(join(pluginDownloadsFolder(home, "vscode"), "editor-new", "def", "files", "ok.bin"))).toBe(true);
    expect(existsSync(join(pluginDownloadsFolder(home, "other"), "editor-old", "abc", "files", "x.bin"))).toBe(true);
    const dropped = lines.filter((l) => l.includes("dropped"));
    expect(dropped).toHaveLength(1);
    expect(dropped[0]).toContain("editor-old");
    expect(dropped[0]).toContain("8 bytes");
  });

  test("a child's folder (@name) and the shared temp folder are never taken for a download, and nothing outside the plugin's folder is touched", async () => {
    const home = homeOf();
    const { s } = withLog(home);
    put(pluginDownloadsFolder(home, "moss"), "gone/abc/f", "x");
    put(pluginDownloadsFolder(home, "moss/kid"), "editor/abc/f", "kid's");
    put(join(home, "run", "plugin-downloads", ".tmp"), "part", "tmp");
    await s.dropUndeclared("moss", []);
    expect(existsSync(join(pluginDownloadsFolder(home, "moss"), "gone"))).toBe(false);
    expect(existsSync(join(pluginDownloadsFolder(home, "moss/kid"), "editor", "abc", "f"))).toBe(true);
    expect(existsSync(join(home, "run", "plugin-downloads", ".tmp", "part"))).toBe(true);
  });

  test("a link inside a dropped folder is removed as a link; its target is not touched, and a link at the name's own place is left", async () => {
    const home = homeOf();
    const { s } = withLog(home);
    const outside = homeOf();
    writeFileSync(join(outside, "precious"), "mine");
    const base = pluginDownloadsFolder(home, "vscode");
    put(base, "old/abc/f", "x");
    symlinkSync(outside, join(base, "old", "link-to-folder"));
    symlinkSync(join(outside, "precious"), join(base, "old", "link-to-file"));
    symlinkSync(outside, join(base, "linked-name"));
    await s.dropUndeclared("vscode", []);
    expect(existsSync(join(base, "old"))).toBe(false);
    expect(readFileSync(join(outside, "precious"), "utf8")).toBe("mine");
    expect(readdirSync(outside)).toEqual(["precious"]);
    expect(lstatSync(join(base, "linked-name")).isSymbolicLink()).toBe(true);
  });

  test("a name something still runs from is left; a manifest that did not load names nothing, so nothing is dropped", async () => {
    const home = homeOf();
    const { s } = withLog(home);
    const base = pluginDownloadsFolder(home, "vscode");
    put(base, "running/abc/f", "x");
    put(base, "idle/abc/f", "x");
    await s.dropUndeclared("vscode", [], (name) => name === "running");
    expect(existsSync(join(base, "running"))).toBe(true);
    expect(existsSync(join(base, "idle"))).toBe(false);
    // The guard the engine applies to a record: no manifest, or a refused plugin, drops nothing; a loaded one names every platform's download.
    expect(declaredDownloadNames(undefined)).toBeUndefined();
    expect(declaredDownloadNames({ manifest: undefined, state: "invalid" })).toBeUndefined();
    expect(declaredDownloadNames({ manifest: { downloads: { a: {} } }, state: "invalid" })).toBeUndefined();
    expect(declaredDownloadNames({ manifest: { downloads: { a: {}, b: {} } }, state: "running" })).toEqual(["a", "b"]);
    expect(declaredDownloadNames({ manifest: {}, state: "running" })).toEqual([]);
  });

  test("no folder for the plugin is no error", async () => {
    const { s } = withLog(homeOf());
    await s.dropUndeclared("nobody", ["x"]);
  });
});

describe("unpacking", () => {
  const refused = async (name: string, bytes: Uint8Array, over: Partial<Download> = {}) => {
    const home = homeOf();
    files.set(`/${name}`, bytes);
    const d = decl(`/${name}`, bytes, over);
    const why = await failure(store(home).fetch("office", "bad", d));
    expect([name, existsSync(downloadFolder(home, "office", "bad", d.sha256))]).toEqual([name, false]);
    expect(tmpEmpty(home)).toBe(true);
    return why;
  };

  test("a zip entry with `..`, an absolute path or a link is refused, with why", async () => {
    const slip = await refused("slip.zip", zipOf([{ name: "ok.js", data: "1" }, { name: "../../evil.js", data: "x" }]));
    const abs = await refused("abs.zip", zipOf([{ name: "/etc/evil.js", data: "x" }]));
    const link = await refused("link.zip", zipOf([{ name: "l.js", data: "/etc/hosts", mode: 0o120777 }]));
    const dev = await refused("dev.zip", zipOf([{ name: "fifo", data: "", mode: 0o010644 }]));
    console.log(`evidence: zip refused: ${slip} | ${abs} | ${link} | ${dev}`);
    expect(slip).toContain("leaves its folder");
    expect(abs).toContain("absolute path");
    expect(link).toContain("is a link");
    expect(dev).toContain("isn't a file or a folder");
  });

  test("a tar.gz with a link or `..` is refused", async () => {
    const link = await refused("link.tgz", tgz([{ path: "a.js", data: "1" }, { path: "l", type: "2", linkname: "/etc/hosts" }]), { unpack: "tar.gz" });
    const hard = await refused("hard.tgz", tgz([{ path: "a.js", data: "1" }, { path: "h", type: "1", linkname: "a.js" }]), { unpack: "tar.gz" });
    const slip = await refused("slip.tgz", tgz([{ path: "../x.js", data: "1" }]), { unpack: "tar.gz" });
    console.log(`evidence: tar.gz refused: ${link} | ${hard} | ${slip}`);
    expect(link).toContain("isn't a regular file");
    expect(hard).toContain("isn't a regular file");
    expect(slip).toContain("the path");
  });

  test("`root` keeps only that folder's contents; tar.gz and none work", async () => {
    const home = homeOf();
    const s = store(home);
    const d = { ...decl("/editor.zip", EDITOR), root: "dist" };
    await s.fetch("office", "editor", d);
    const dir = join(downloadFolder(home, "office", "editor", d.sha256), "files");
    expect(readdirSync(dir).sort()).toEqual(["app.wasm", "index.js"]);
    expect(readFileSync(join(dir, "index.js"), "utf8")).toBe("export const x = 1;\n");
    // A root the archive doesn't have is refused.
    expect(await failure(store(homeOf()).fetch("office", "editor", { ...d, root: "web" }))).toContain("no folder web");

    const tar = tgz([{ path: "package/", type: "5" }, { path: "package/out/main.js", data: "main" }, { path: "package/.DS_Store", data: "x" }]);
    files.set("/code.tgz", tar);
    const t = decl("/code.tgz", tar, { unpack: "tar.gz", root: "package" });
    await s.fetch("office", "code", t);
    expect(readFileSync(join(downloadFolder(home, "office", "code", t.sha256), "files", "out", "main.js"), "utf8")).toBe("main");

    const wasm = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
    files.set("/x/engine.wasm", wasm);
    const n = decl("/x/engine.wasm", wasm, { unpack: "none" });
    await s.fetch("office", "engine", n);
    expect(readdirSync(join(downloadFolder(home, "office", "engine", n.sha256), "files"))).toEqual(["engine.wasm"]);
  });
});

describe("the engine stays responsive while a large download unpacks", () => {
  /** Runs `work` while a 10 ms timer ticks, and gives the longest gap between ticks and how long `work` took. */
  async function ticking(work: () => Promise<unknown>): Promise<{ maxGap: number; took: number; ticks: number }> {
    let last = performance.now();
    let maxGap = 0;
    let ticks = 0;
    const timer = setInterval(() => {
      const now = performance.now();
      maxGap = Math.max(maxGap, now - last);
      last = now;
      ticks++;
    }, 10);
    const start = performance.now();
    try {
      await work();
    } finally {
      clearInterval(timer);
    }
    const end = performance.now();
    maxGap = Math.max(maxGap, end - last);
    return { maxGap, took: end - start, ticks };
  }

  for (const kind of ["zip", "tar.gz"] as const) {
    test(`a ${kind} that unpacks to 128 MB unpacks while a timer keeps ticking on schedule`, async () => {
      const home = homeOf();
      // Generated here, never committed: one stored file of random bytes (nothing to inflate, all CRC and writing) and one
      // that inflates from little to much.
      const noise = new Uint8Array(randomBytes(80 * 1024 * 1024));
      const plain = "a".repeat(48 * 1024 * 1024);
      const archive = kind === "zip"
        ? zipOf([{ name: "web/" }, { name: "web/engine.wasm", data: noise }, { name: "web/plain.txt", data: plain, deflate: true }])
        : tgz([{ path: "web/engine.wasm", data: noise }, { path: "web/plain.txt", data: plain }]);
      const file = join(home, `big.${kind}`);
      writeFileSync(file, archive);
      const work = join(home, "stage");
      mkdirSync(work);
      let placed: { path: string; size: number }[] = [];
      const r = await ticking(async () => { placed = await unpackDownload(file, { url: `https://dl.test/big.${kind}`, unpack: kind }, join(work, "files"), work); });
      console.log(`evidence: ${kind} of ${archive.byteLength} bytes unpacked in ${Math.round(r.took)} ms; a 10 ms timer ticked ${r.ticks} times, its longest gap ${Math.round(r.maxGap)} ms`);
      expect(placed).toEqual([{ path: "web/engine.wasm", size: noise.byteLength }, { path: "web/plain.txt", size: plain.length }]);
      expect(readFileSync(join(work, "files", "web", "plain.txt"), "utf8").length).toBe(plain.length);
      // On schedule: no gap a whole unpack long, and the timer kept running through it.
      expect(r.maxGap).toBeLessThan(500);
      expect(r.ticks).toBeGreaterThan(Math.floor(r.took / 50));
      rmSync(home, { recursive: true, force: true });
    }, 60_000);
  }
});

describe("a plugin removed during an unpack", () => {
  test("a plugin removed during an unpack leaves no folder behind", async () => {
    const home = homeOf();
    const s = store(home);
    const big = zipOf(Array.from({ length: 16 }, (_, i) => ({ name: `part${i}.bin`, data: new Uint8Array(randomBytes(4 * 1024 * 1024)) })));
    files.set("/removed.zip", big);
    const d = decl("/removed.zip", big);
    const fetching = s.fetch("office", "editor", d).then(() => "placed", (e: Error) => e.message);
    // Wait for the unpack to begin: its staging folder appears beside the download's versions.
    const parent = join(pluginDownloadsFolder(home, "office"), "editor");
    let sawStage = false;
    for (let i = 0; i < 2000 && !sawStage; i++) {
      sawStage = existsSync(parent) && readdirSync(parent).some((n) => n.startsWith(".stage-"));
      if (!sawStage) await Bun.sleep(2);
    }
    expect(sawStage).toBe(true);
    await s.forget("office");
    const how = await fetching;
    await Bun.sleep(100);
    console.log(`evidence: removed during its unpack: the fetch ended "${how}"; the plugin's folder is there afterwards: ${existsSync(pluginDownloadsFolder(home, "office"))}`);
    expect(how).toContain("cancelled");
    expect(existsSync(pluginDownloadsFolder(home, "office"))).toBe(false);
    expect(s.status("office", "editor", d).state).toBe("absent");
  }, 60_000);
});

/** The buffer memory held when nothing is being freed any more: what earlier rows of this process left goes over some turns after a collection, and a
 *  start read before that hides as much of what is held afterwards (4 MiB of 256 in run 51236174874). */
async function settledExternal(): Promise<number> {
  let last = Number.POSITIVE_INFINITY;
  for (let same = 0, i = 0; same < 3 && i < 200; i++) {
    Bun.gc(true);
    await Bun.sleep(10);
    const now = process.memoryUsage().external;
    same = now < last ? 0 : same + 1;
    last = now;
  }
  return last;
}

/** The most typed-array and Buffer memory held while `work` runs: Bun counts it as `external` (its `arrayBuffers` reads 0), sampled after a full collection, so
 *  it is what is held, not garbage waiting.
 *
 *  The number is the whole process's, so what `work` holds is what stands above the rest of the process. The rest isn't still: memory of earlier rows can be let go
 *  seconds later (1.4 and 2.9 MiB of it in jobs 158851875299 and 158848754956), and measured from the start alone that much of what `work` holds goes missing. So it is
 *  measured from the lower of two readings, before the work and after it: what went in between counts for `work`, never against it. */
async function peakHeld(work: () => Promise<unknown>): Promise<number> {
  const start = await settledExternal();
  let peak = 0;
  let running = true;
  const sampler = (async () => {
    while (running) {
      Bun.gc(true);
      peak = Math.max(peak, process.memoryUsage().external);
      await Bun.sleep(5);
    }
  })();
  try {
    await work();
  } finally {
    running = false;
    await sampler;
  }
  return peak - Math.min(start, await settledExternal());
}

describe("memory while unpacking", () => {
  for (const kind of ["zip", "tar.gz"] as const) {
    test(`a ${kind} that unpacks to 256 MiB holds far less than that while it unpacks (each entry written as it inflates)`, async () => {
      const home = homeOf();
      // Zeros: the archive is small and inflates to 256 MiB, so what is held is the unpacker's, not the archive's.
      // Made in a function of its own, so the 256 MiB of zeros is garbage before the measuring starts.
      const file = join(home, `zeros.${kind}`);
      const size = ((): number => {
        const zeros = new Uint8Array(256 * 1024 * 1024);
        const archive = kind === "zip" ? zipOf([{ name: "big.bin", data: zeros, deflate: true }]) : tgz([{ path: "big.bin", data: zeros }]);
        writeFileSync(file, archive);
        return archive.byteLength;
      })();
      const work = join(home, "stage");
      mkdirSync(work);
      const peak = await peakHeld(() => unpackDownload(file, { url: `https://dl.test/zeros.${kind}`, unpack: kind }, join(work, "files"), work));
      console.log(`evidence: ${kind} of ${size} bytes unpacked to 256 MiB; the most buffer memory held at once was ${Math.round(peak / (1024 * 1024))} MiB`);
      expect(readdirSync(join(work, "files"))).toEqual(["big.bin"]);
      expect(peak).toBeLessThan(64 * 1024 * 1024);
      rmSync(home, { recursive: true, force: true });
    }, 120_000);
  }
});

const HELD = 256 * 1024 * 1024;
/** What the meter's reading of a held copy may be short by: the process's other memory still moves by a few bytes between the readings, up and down. */
const STIR = 1024 * 1024;
/** Holds 256 MiB, every page of it written, until the process's own count has it (the count can come after the memory on a busy runner: run 50479968328; at most
 *  5 s), and lets it go. */
async function holdACopy(): Promise<void> {
  const before = process.memoryUsage().external;
  const held = new Uint8Array(HELD);
  for (let at = 0; at < held.byteLength; at += 4096) held[at] = 1;
  for (let i = 0; i < 100 && process.memoryUsage().external - before < HELD - STIR; i++) await Bun.sleep(50);
  // Long enough for the meter to look (it looks every 5 ms, after a full collection).
  await Bun.sleep(200);
  expect(held[4096]).toBe(1);
  held.buffer.transfer(0);
}

test("the meter sees a held copy: holding the 256 MiB at once reads as at least that", async () => {
  const seen = await peakHeld(() => holdACopy());
  console.log(`evidence: the meter's control: a 256 MiB array held reads as ${seen} bytes (${Math.round(seen / (1024 * 1024))} MiB)`);
  expect(seen).toBeGreaterThanOrEqual(HELD - STIR);
}, 60_000);

test("the meter sees all of a held copy also when something older is let go before the copy is there", async () => {
  const older = new Uint8Array(8 * 1024 * 1024).fill(1);
  const seen = await peakHeld(async () => {
    older.buffer.transfer(0);
    await holdACopy();
  });
  console.log(`evidence: the meter's control with 8 MiB let go meanwhile: ${seen} bytes`);
  expect(seen).toBeGreaterThanOrEqual(HELD - STIR);
}, 60_000);

describe("the archive's own top folder", () => {
  test("a ./ entry (tar -C dist .) is skipped and ./-prefixed paths are taken, in a zip and a tar.gz", async () => {
    for (const kind of ["zip", "tar.gz"] as const) {
      const home = homeOf();
      const archive = kind === "zip"
        ? zipOf([{ name: "./" }, { name: "./index.js", data: "1" }, { name: "./assets/" }, { name: "./assets/a.css", data: "a{}" }])
        : tgz([{ path: "./", type: "5" }, { path: "./index.js", data: "1" }, { path: "./assets/", type: "5" }, { path: "./assets/a.css", data: "a{}" }]);
      const file = join(home, `top.${kind}`);
      writeFileSync(file, archive);
      const work = join(home, "stage");
      mkdirSync(work);
      const placed = await unpackDownload(file, { url: `https://dl.test/top.${kind}`, unpack: kind }, join(work, "files"), work);
      console.log(`evidence: ${kind} with a ./ entry placed ${JSON.stringify(placed.map((p) => p.path))}`);
      expect(placed.map((p) => p.path)).toEqual(["assets/a.css", "index.js"]);
    }
  });
});

describe("the streamed tar's file", () => {
  const openFds = () => readdirSync("/dev/fd").length;
  test("a large archive refused mid-stream releases its file, and a read error is a refusal", async () => {
    if (process.platform === "win32") return; // no /dev/fd to count there
    const home = homeOf();
    // 64 MiB of a file, then a link: refused at the link, with the rest of the archive unread.
    const file = join(home, "late-link.tgz");
    writeFileSync(file, tgz([{ path: "big.bin", data: new Uint8Array(64 * 1024 * 1024) }, { path: "l", type: "2", linkname: "/etc/hosts" }, { path: "after.bin", data: new Uint8Array(8 * 1024 * 1024) }]));
    const before = openFds();
    const work = join(home, "stage");
    mkdirSync(work);
    const why = await unpackDownload(file, { url: "https://dl.test/late-link.tgz", unpack: "tar.gz" }, join(work, "files"), work).then(() => "placed", (e: Error) => `${e instanceof UnpackRefused ? "refused" : "threw"}: ${e.message}`);
    await Bun.sleep(50);
    const after = openFds();
    // An archive that isn't there: a refusal, not an unhandled error.
    const work2 = join(home, "stage2");
    mkdirSync(work2);
    const missing = await unpackDownload(join(home, "gone.tgz"), { url: "https://dl.test/gone.tgz", unpack: "tar.gz" }, join(work2, "files"), work2).then(() => "placed", (e: Error) => `${e instanceof UnpackRefused ? "refused" : "threw"}: ${e.message}`);
    console.log(`evidence: refused mid-stream: ${why}; open files before ${before}, after ${after}; a missing archive: ${missing}`);
    expect(why).toContain("refused: l isn't a regular file");
    expect(after).toBeLessThanOrEqual(before);
    expect(missing).toMatch(/^refused: .*ENOENT/);
  }, 60_000);
});

describe("the fetch's own clean-up", () => {
  test("a temp file that can't be opened leaves no timer and no abort listener behind", async () => {
    let listeners = 0;
    const signal = { aborted: false, addEventListener: () => { listeners++; }, removeEventListener: () => { listeners--; } } as unknown as AbortSignal;
    const live = new Set<unknown>();
    const realSet = globalThis.setTimeout;
    const realClear = globalThis.clearTimeout;
    globalThis.setTimeout = ((fn: () => void, ms?: number) => { const t = realSet(fn, ms); live.add(t); return t; }) as typeof setTimeout;
    globalThis.clearTimeout = ((t: ReturnType<typeof setTimeout>) => { live.delete(t); realClear(t); }) as typeof clearTimeout;
    let why = "";
    try {
      why = await streamDownload("https://dl.test/editor.zip", { size: 10, dest: join(homeOf(), "no", "such", "folder", "x.part"), signal, platform }).then(() => "opened", (e: Error) => e.message);
    } finally {
      globalThis.setTimeout = realSet;
      globalThis.clearTimeout = realClear;
    }
    console.log(`evidence: a refused open (${why.slice(0, 60)}) left ${live.size} timers and ${listeners} listeners`);
    expect(why).toContain("ENOENT");
    expect(live.size).toBe(0);
    expect(listeners).toBe(0);
  });
});

describe("the store's races", () => {
  test("a manifest flipped back to a pin whose fetch is being stopped fetches it afresh", async () => {
    const home = homeOf();
    const s = store(home);
    const v1 = zipOf([{ name: "v.txt", data: "one" }]);
    const v2 = zipOf([{ name: "v.txt", data: "two" }]);
    files.set("/slow/flip1.zip", v1);
    files.set("/flip2.zip", v2);
    gate = new Promise((r) => { release = r; });
    const d1 = decl("/slow/flip1.zip", v1);
    const first = s.fetch("office", "editor", d1).then(() => "placed", (e: Error) => e.message);
    await Bun.sleep(20);
    const second = s.fetch("office", "editor", decl("/flip2.zip", v2)).then(() => "placed", (e: Error) => e.message); // stops v1's
    const back = s.fetch("office", "editor", d1); // and back to v1 while it stops
    release?.();
    gate = undefined;
    const out = await back;
    console.log(`evidence: flipped back to v1: ${JSON.stringify(out)}; the stopped v1 fetch ended "${await first}", v2's "${await second}"`);
    expect(out).toEqual({ base: "/_x/office/editor/" });
    expect(s.status("office", "editor", d1).state).toBe("ready");
  });

  test("a plugin installed again while its removal runs keeps the new download's folder", async () => {
    const home = homeOf();
    const s = store(home);
    const one = zipOf([{ name: "a.txt", data: "1" }]);
    files.set("/slow/again.zip", one);
    gate = new Promise((r) => { release = r; });
    const d = decl("/slow/again.zip", one);
    const old = s.fetch("office", "editor", d).catch(() => undefined);
    await Bun.sleep(20);
    const removing = s.forget("office");
    const again = s.fetch("office", "editor", { ...d }); // the plugin back, during the removal's wait
    release?.();
    gate = undefined;
    await Promise.all([old, removing]);
    expect(await again).toEqual({ base: "/_x/office/editor/" });
    const kept = existsSync(join(downloadFolder(home, "office", "editor", d.sha256), DOWNLOAD_STAMP));
    console.log(`evidence: installed again during its removal: the new download's folder is there afterwards: ${kept}`);
    expect(kept).toBe(true);
    expect(s.status("office", "editor", d).state).toBe("ready");
  });

  test("removed, installed again, then removed again: no folder and no fetch left", async () => {
    const home = homeOf();
    const s = store(home);
    const one = zipOf([{ name: "a.txt", data: "1" }]);
    files.set("/slow/twice.zip", one);
    gate = new Promise((r) => { release = r; });
    const d = decl("/slow/twice.zip", one);
    const first = s.fetch("office", "editor", d).catch(() => undefined);
    await Bun.sleep(20);
    const removing1 = s.forget("office");
    const again = s.fetch("office", "editor", d).then(() => "placed", (e: Error) => e.message); // during removal 1
    const removing2 = s.forget("office");
    release?.();
    gate = undefined;
    await Promise.all([first, removing1, removing2]);
    const how = await again;
    await Bun.sleep(50);
    const left = existsSync(pluginDownloadsFolder(home, "office"));
    console.log(`evidence: removed, installed again, removed again: the fetch between ended "${how}"; a folder left: ${left}; its state now: ${s.status("office", "editor", d).state}`);
    expect(how).toContain("cancelled");
    expect(left).toBe(false);
    expect(s.status("office", "editor", d).state).toBe("absent");
  });

  test("a copy laid out by another root isn't served as ready, and the next fetch lays it out again", async () => {
    const home = homeOf();
    const s = store(home);
    const d = decl("/editor.zip", EDITOR);
    await s.fetch("office", "editor", d);
    const dist = { ...d, root: "dist" };
    const before = s.status("office", "editor", dist).state;
    await Bun.sleep(20);
    await s.fetch("office", "editor", dist);
    const files_ = readdirSync(join(downloadFolder(home, "office", "editor", d.sha256), "files")).sort();
    console.log(`evidence: root changed on the same archive: status was "${before}", then placed again with ${JSON.stringify(files_)}`);
    expect(before).toBe("absent");
    expect(files_).toEqual(["app.wasm", "index.js"]);
    expect(s.status("office", "editor", d).state).toBe("absent");
  });
});

describe("file modes", () => {
  const modeOf = (p: string) => statSync(p).mode & 0o7777;
  test("a zip keeps the modes it recorded on Unix, a tar.gz its modes; setuid, setgid and sticky are stripped; none recorded is 0644", async () => {
    if (process.platform === "win32") return; // no Unix modes to keep there
    const home = homeOf();
    const zip = zipOf([{ name: "bin/deno", data: "x", mode: 0o104755 }, { name: "lib/a.js", data: "a", mode: 0o100600 }, { name: "README", data: "r", dos: true }]);
    const tar = tgz([{ path: "ffmpeg", data: "x", mode: 0o6755 }, { path: "ffprobe", data: "y", mode: 0o1755 }, { path: "notes.txt", data: "n", mode: 0o600 }]);
    const placed: Record<string, number> = {};
    for (const [kind, bytes] of [["zip", zip], ["tar.gz", tar]] as const) {
      const file = join(home, `modes.${kind}`);
      writeFileSync(file, bytes);
      const work = join(home, `stage-${kind}`);
      mkdirSync(work);
      await unpackDownload(file, { url: `https://dl.test/modes.${kind}`, unpack: kind }, join(work, "files"), work);
      for (const f of (kind === "zip" ? ["bin/deno", "lib/a.js", "README"] : ["ffmpeg", "ffprobe", "notes.txt"])) placed[`${kind}:${f}`] = modeOf(join(work, "files", f));
    }
    console.log(`evidence: modes placed: ${Object.entries(placed).map(([k, m]) => `${k}=${m.toString(8)}`).join(" ")}`);
    expect(placed).toEqual({ "zip:bin/deno": 0o755, "zip:lib/a.js": 0o600, "zip:README": 0o644, "tar.gz:ffmpeg": 0o755, "tar.gz:ffprobe": 0o755, "tar.gz:notes.txt": 0o600 });
  });
});

describe("downloads for a platform", () => {
  const record = (id: string, downloads: Record<string, Download>) => ({ id, enabled: true, state: "running", granted: [], manifest: { manifest: 1, id, name: id, downloads } });
  const ctxOf = (id: string, downloads: Record<string, Download>) => ({ pluginId: id, process: "own", caller: { kind: "plugin", pluginId: id }, record: record(id, downloads), path: "downloads.status" }) as never;
  test("list names only this environment's downloads; another platform's is refused as not for this environment", async () => {
    const home = homeOf();
    const api = downloadsApi(store(home), { platform: "linux-x64" });
    const d = decl("/editor.zip", EDITOR);
    const all = { everywhere: d, mine: { ...d, platform: ["linux-x64", "linux-arm64"] }, mac: { ...d, platform: "darwin-arm64" } } as Record<string, Download>;
    const names = await api["downloads.list"]!(ctxOf("video", all), []);
    const why = await failure(Promise.resolve().then(() => api["downloads.status"]!(ctxOf("video", all), ["mac"])));
    const fetchWhy = await failure(Promise.resolve().then(() => api["downloads.fetch"]!(ctxOf("video", all), ["mac"])));
    console.log(`evidence: on linux-x64, list gives ${JSON.stringify(names)}; the mac download: ${why}`);
    expect(names).toEqual(["everywhere", "mine"]);
    expect(why).toContain("is not for this environment");
    expect(fetchWhy).toContain("is not for this environment");
    expect(await api["downloads.status"]!(ctxOf("video", all), ["mine"])).toEqual({ state: "absent", size: d.size });
  });
});

describe("the API", () => {
  const record = (id: string, downloads?: Record<string, Download>) => ({ id, enabled: true, state: "running", granted: [], manifest: { manifest: 1, id, name: id, ...(downloads ? { downloads } : {}) } });
  const ctx = (id: string, downloads?: Record<string, Download>) => ({ pluginId: id, process: "ui", caller: { kind: "plugin", pluginId: id }, record: record(id, downloads), path: "downloads.status" }) as never;

  test("a plugin fetches and reads its own download; another plugin can't read or fetch it", async () => {
    const home = homeOf();
    const s = store(home);
    const api = downloadsApi(s);
    const d = decl("/editor.zip", EDITOR);
    expect(await api["downloads.fetch"]!(ctx("office", { editor: d }), ["editor"])).toEqual({ base: "/_x/office/editor/" });
    expect(await api["downloads.status"]!(ctx("office", { editor: d }), ["editor"])).toMatchObject({ state: "ready", base: "/_x/office/editor/" });
    // Another plugin names no such download: refused, whatever name it gives.
    const other = await failure(Promise.resolve().then(() => api["downloads.status"]!(ctx("notes"), ["editor"])));
    const otherFetch = await failure(Promise.resolve().then(() => api["downloads.fetch"]!(ctx("notes"), ["editor"])));
    console.log(`evidence: another plugin refused: ${other} | ${otherFetch}`);
    expect(other).toBe('notes\'s manifest names no download "editor"');
    expect(otherFetch).toBe('notes\'s manifest names no download "editor"');
    // Even one that names the same download for itself reaches only its own folder (absent until it fetches).
    expect(await api["downloads.status"]!(ctx("notes", { editor: d }), ["editor"])).toEqual({ state: "absent", size: d.size });
    expect(await failure(Promise.resolve().then(() => api["downloads.status"]!(ctx("office", { editor: d }), [""])))).toContain("a download's name");
  });

  test("a host half reads a file of its own ready download, index.html included; `..`, a link out, over 4 MiB, not ready and another plugin's are refused", async () => {
    const home = homeOf();
    const s = store(home);
    const api = downloadsApi(s);
    const web = zipOf([{ name: "index.html", data: "<script src=\"main-4f2a.js\"></script>" }, { name: "snippets/eframe-x/inline0.js", data: "1" }]);
    files.set("/web.zip", web);
    const d = decl("/web.zip", web);
    const own = (path: string, opts?: unknown) => Promise.resolve().then(() => api["downloads.read"]!(ctx("office", { web: d }), opts === undefined ? ["web", path] : ["web", path, opts]));
    const notReady = await failure(own("index.html", { encoding: "utf8" }));
    await s.fetch("office", "web", d);
    const html = await own("index.html", { encoding: "utf8" });
    console.log(`evidence: downloads.read index.html: ${JSON.stringify(html)}`);
    expect(html).toBe('<script src="main-4f2a.js"></script>');
    expect(await own("snippets/eframe-x/inline0.js")).toEqual(new TextEncoder().encode("1"));
    const files_ = join(downloadFolder(home, "office", "web", d.sha256), "files");
    writeFileSync(join(home, "secret.txt"), "PROBE_SECRET=dummy123");
    symlinkSync(join(home, "secret.txt"), join(files_, "out.txt"));
    writeFileSync(join(files_, "big.bin"), new Uint8Array(4 * 1024 * 1024 + 1));
    const dots = await failure(own("../web/files/index.html"));
    const link = await failure(own("out.txt", { encoding: "utf8" }));
    const big = await failure(own("big.bin"));
    const other = await failure(Promise.resolve().then(() => api["downloads.read"]!(ctx("notes"), ["web", "index.html"])));
    console.log(`evidence: downloads.read refused: not ready: ${notReady} | ..: ${dots} | link: ${link} | big: ${big} | other plugin: ${other}`);
    expect(notReady).toContain("isn't ready");
    expect(dots).toContain("isn't a plain path");
    expect(link).toContain("leads out of its folder");
    expect(big).toContain("4194305 bytes");
    expect(other).toBe('notes\'s manifest names no download "web"');
  });

  test("the store lives under the run folder, each pin's files in <name>/<sha256>/files (the app serves no other shape)", () => {
    const home = homeOf();
    mkdirSync(home, { recursive: true });
    expect(pluginDownloadsFolder(home, "office")).toBe(join(home, "run", "plugin-downloads", "office"));
    expect(store(home).filesFolder("office", "editor", { sha256: "c".repeat(64) })).toBe(join(home, "run", "plugin-downloads", "office", "editor", "c".repeat(64), "files"));
  });

  test("a plugin with 10 downloads, 5 for each of two platforms, gets a valid view listing only this environment's", () => {
    const home = homeOf();
    const d = decl("/editor.zip", EDITOR);
    const downloads = Object.fromEntries([...Array.from({ length: 5 }, (_, i) => [`mac${i}`, { ...d, platform: "darwin-arm64" }]), ...Array.from({ length: 5 }, (_, i) => [`win${i}`, { ...d, platform: "windows-x64" }])]);
    const record = { id: "office", name: "Office", enabled: true, state: "running", treeHash: `sha256:${"7".repeat(64)}`, source: "local", granted: [], folder: "/p/office", manifest: { manifest: 1, id: "office", name: "Office", client: { entry: "client/index.js" }, downloads } };
    const registry = { list: () => [record], entries: () => [] } as never;
    const [view] = uiPluginViews(registry, undefined, undefined, store(home), "windows-x64");
    const parsed = UiPluginView.safeParse(view);
    console.log(`evidence: 5 + 5 downloads on windows-x64: the view lists ${JSON.stringify(view?.downloads?.map((x) => x.name))}, and the wire schema takes it: ${parsed.success}`);
    expect(view?.downloads?.map((x) => x.name)).toEqual(["win0", "win1", "win2", "win3", "win4"]);
    expect(parsed.success).toBe(true);
  });

  test("the plugin's UI view names each download with its pinned hash and the engine's folder for it", () => {
    const home = homeOf();
    const d = decl("/editor.zip", EDITOR);
    const record = { id: "office", name: "Office", enabled: true, state: "running", treeHash: "sha256:x", source: "local", granted: [], folder: "/p/office", manifest: { manifest: 1, id: "office", name: "Office", client: { entry: "client/index.js" }, downloads: { editor: d } } };
    const registry = { list: () => [record], entries: () => [] } as never;
    const [view] = uiPluginViews(registry, undefined, undefined, store(home));
    expect(view?.downloads).toEqual([{ name: "editor", sha256: d.sha256, folder: join(home, "run", "plugin-downloads", "office", "editor", d.sha256, "files") }]);
    expect(uiPluginViews(registry)[0]?.downloads).toBeUndefined();
  });
});

describe("downloads.program", () => {
  const RUNS = { process: "own", programs: true } as const;
  const ctxWith = (id: string, downloads: Record<string, Download>, host?: Record<string, unknown>) => ({
    pluginId: id, process: "own", caller: { kind: "plugin", pluginId: id }, path: "downloads.program",
    record: { id, enabled: true, state: "running", granted: [], manifest: { manifest: 1, id, name: id, downloads, ...(host !== undefined ? { host } : {}) } },
  }) as never;
  const TOOL = zipOf([{ name: "bin/tool", data: "#!/bin/sh\necho hi\n", mode: 0o100644 }, { name: "lib/x.txt", data: "x", mode: 0o100644 }]);
  files.set("/tool.zip", TOOL);

  test("a host half that runs programs gets its download's program, made executable; any other host half, another platform's download and a changed file are refused", async () => {
    const home = homeOf();
    const s = store(home);
    const api = downloadsApi(s, { platform: "darwin-arm64" });
    const d = decl("/tool.zip", TOOL);
    const program = (host: Record<string, unknown> | undefined, args: unknown[], downloads: Record<string, Download> = { tool: d }) =>
      failure(Promise.resolve().then(() => api["downloads.program"]!(ctxWith("office", downloads, host), args)));
    await api["downloads.fetch"]!(ctxWith("office", { tool: d }, RUNS), ["tool"]);
    // Only a process of its own with `programs`.
    const refusals = [await program(undefined, ["tool", "bin/tool"]), await program({ process: "own" }, ["tool", "bin/tool"]), await program({ programs: true }, ["tool", "bin/tool"])];
    for (const r of refusals) expect(r).toBe(`office's host half doesn't run programs: its manifest's host needs "process": "own" and "programs": true (or { "picks": "files" })`);
    const before = statSync(join(s.filesFolder("office", "tool", d), "bin", "tool")).mode & 0o777;
    const got = (await api["downloads.program"]!(ctxWith("office", { tool: d }, RUNS), ["tool", "bin/tool"])) as { path: string; dir: string };
    const dir = realpathSync(s.filesFolder("office", "tool", d));
    expect(got).toEqual({ path: join(dir, "bin", "tool"), dir });
    const after = statSync(got.path).mode & 0o777;
    expect([before, after]).toEqual([0o644, 0o755]);
    // A second ask passes the same check (a mode change keeps the time it reads).
    expect(await api["downloads.program"]!(ctxWith("office", { tool: d }, RUNS), ["tool", "bin/tool"])).toEqual(got);
    // Another platform's download, a path out of it and a file changed since it was placed are refused.
    const elsewhere = await program(RUNS, ["tool", "bin/tool"], { tool: { ...d, platform: "windows-x64" } });
    expect(elsewhere).toBe("tool is not for this environment (it is for windows-x64; this is darwin-arm64)");
    expect(await program(RUNS, ["tool", "../tool"])).toContain("isn't a plain path");
    writeFileSync(join(dir, "lib", "x.txt"), "changed");
    expect(await program(RUNS, ["tool", "lib/x.txt"])).toContain("changed since it was checked");
    console.log(`downloads.program: mode ${before.toString(8)} -> ${after.toString(8)}; refused without own+programs: ${refusals.length}/3; another platform's: ${elsewhere}`);
  });

  test("a process that runs programs reads its own download folders for this environment, never writes them; others read none", () => {
    const home = "/home/m";
    const any = decl("/tool.zip", TOOL);
    const downloads = { a: any, w: { ...any, platform: "windows-x64" }, m: { ...any, platform: "darwin-arm64" } } as Record<string, Download>;
    const root = join(home, "run", "plugin-downloads");
    expect(programDownloadFolders(home, "office", { downloads, host: RUNS } as never, "darwin-arm64")).toEqual([join(root, "office", "a"), join(root, "office", "m")]);
    expect(programDownloadFolders(home, "moss/kid", { downloads, host: RUNS } as never, "windows-x64")).toEqual([join(root, "moss", "@kid", "a"), join(root, "moss", "@kid", "w")]);
    expect(programDownloadFolders(home, "office", { downloads, host: { process: "own" } } as never, "darwin-arm64")).toEqual([]);
    const downloadReads = programDownloadFolders(home, "office", { downloads, host: RUNS } as never, "darwin-arm64");
    const base = { mossHome: home, userHome: "/home/u", tree: "/home/m/plugins/office", tmp: "/home/m/run/plugin-tmp/own_office", data: "/home/m/plugin-data/office", key: "own:office", reads: [], outsideReads: [], helperReads: [], network: "none" as const, execBun: "/home/m/bin/bun" };
    const runs = hostProcessFence({ ...base, programs: { read: [], write: [] }, downloadReads });
    expect(downloadReads.every((f) => runs.read.includes(f))).toBe(true);
    expect(runs.write.some((w) => w.startsWith(root))).toBe(false);
    expect(runs.read.filter((r) => r.startsWith(root))).toEqual(downloadReads);
    const plain = hostProcessFence({ ...base, downloadReads });
    expect(plain.read.some((r) => r.startsWith(root))).toBe(false);
    console.log(`the fence of office's own process reads ${JSON.stringify(runs.read.filter((r) => r.startsWith(root)).map((r) => r.slice(root.length + 1)))} of the downloads, writes none; a host that runs no programs reads none`);
  });
});
