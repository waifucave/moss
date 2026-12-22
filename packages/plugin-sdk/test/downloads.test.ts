// `downloads` in the manifest: archives the engine fetches for a plugin when it first asks. Each field is checked and
// each refusal named; a child can't carry them; the OK card says what, how big, from where and that it is checked.
import { describe, expect, test } from "bun:test";
import { API_CALLS, COMPONENT_CALLS, DownloadSchema, downloadModuleUrl, fetchUntilReady, importFromDownload, describeOk, downloadFileName, downloadOkLines, downloadRoot, downloadSizeWords, downloadUrlProblem, validateManifest } from "../src/index";

const SHA = "a".repeat(64);
const good = { url: "https://github.com/acme/editor/releases/download/v1/editor.zip", sha256: SHA, size: 14_336_000, unpack: "zip" };
const manifest = (downloads: unknown) => ({ manifest: 1, id: "office", name: "Office", engines: { moss: "^1.0.0" }, client: { entry: "client/index.js" }, downloads });
const errors = (downloads: unknown) => validateManifest(manifest(downloads), { folderName: "office" }).issues.filter((i) => i.severity === "error");
const codes = (downloads: unknown) => errors(downloads).map((i) => i.code);

describe("the manifest field", () => {
  test("a good download passes and is kept on the report's manifest", () => {
    const r = validateManifest(manifest({ editor: { ...good, root: "dist/", title: "Editor" }, wasm: { ...good, url: "https://example.com/x/engine.wasm", unpack: "none" }, vsc: { ...good, unpack: "tar.gz" } }), { folderName: "office" });
    expect(r.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(r.ok).toBe(true);
    expect(Object.keys(r.manifest?.downloads ?? {})).toEqual(["editor", "wasm", "vsc"]);
    expect(r.manifest?.downloads?.editor?.root).toBe("dist/");
    // A download adds no network host to the plugin's pages.
    expect(r.networkHosts).toEqual([]);
  });

  test("each refusal is named", () => {
    expect(codes({ Editor: good })).toEqual(["download_name_invalid"]);
    expect(codes({ ["e".repeat(33)]: good })).toEqual(["download_name_invalid"]);
    expect(codes({ "9lives": good })).toEqual(["download_name_invalid"]);
    expect(codes(Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`d${i}`, good])))).toEqual(["downloads_too_many"]);
    expect(codes([good])).toEqual(["downloads_not_object"]);
    expect(codes({ editor: "https://x.example/a.zip" })).toEqual(["download_not_object"]);
    expect(codes({ editor: { ...good, mirror: "https://y.example" } })).toEqual(["download_field_unknown"]);
    for (const url of ["http://github.com/a.zip", "https://user:pw@github.com/a.zip", "https://@github.com/a.zip", "https://github.com/a.zip#frag", "ftp://x/a.zip", "not a url", "file:///etc/hosts"]) {
      expect([url, codes({ editor: { ...good, url } })]).toEqual([url, ["download_url_invalid"]]);
    }
    expect(codes({ editor: { ...good, url: undefined } })).toEqual(["download_url_invalid"]);
    for (const sha256 of ["A".repeat(64), "a".repeat(63), "g".repeat(64), 12]) expect([sha256, codes({ editor: { ...good, sha256 } })]).toEqual([sha256, ["download_sha256_invalid"]]);
    for (const size of [0, -1, 1.5, 256 * 1024 * 1024 + 1, "14"]) expect([size, codes({ editor: { ...good, size } })]).toEqual([size, ["download_size_invalid"]]);
    expect(codes({ editor: { ...good, size: 256 * 1024 * 1024 } })).toEqual([]);
    for (const unpack of ["tgz", "rar", undefined]) expect([unpack, codes({ editor: { ...good, unpack } })]).toEqual([unpack, ["download_unpack_invalid"]]);
    for (const root of ["/dist", "../dist", "a/../b", "a//b", "a\\b", ".", ""]) expect([root, codes({ editor: { ...good, root } })]).toEqual([root, ["download_root_invalid"]]);
    expect(codes({ editor: { ...good, unpack: "none", url: "https://x.example/engine.wasm", root: "dist" } })).toEqual(["download_root_invalid"]);
    for (const url of ["https://x.example/", "https://x.example/dir/", "https://x.example/.hidden", "https://x.example/a%2Fb"]) {
      expect([url, codes({ editor: { ...good, unpack: "none", url } })]).toEqual([url, ["download_file_name_invalid"]]);
    }
    expect(codes({ editor: { ...good, title: 7 } })).toEqual(["download_title_invalid"]);
    // Every one refuses the plugin.
    expect(validateManifest(manifest({ editor: { ...good, sha256: "x" } }), { folderName: "office" }).ok).toBe(false);
  });

  test("a child carrying downloads is refused, by name", () => {
    const child = validateManifest({ manifest: 1, name: "Kid", engines: { moss: "^1.0.0" }, downloads: { editor: good } }, { parent: { id: "acme", namespace: "acme" }, folderName: "kid" });
    expect(child.issues.filter((i) => i.severity === "error").map((i) => i.code)).toEqual(["downloads_child"]);
    expect(child.ok).toBe(false);
  });

  test("a child of MOSS's own plugins may carry downloads", () => {
    const kid = validateManifest({ manifest: 1, name: "Kid", engines: { moss: "^1.0.0" }, downloads: { editor: good } }, { parent: { id: "moss", namespace: "moss" }, folderName: "kid", bundled: true });
    expect(kid.issues.filter((i) => i.severity === "error").map((i) => i.code)).toEqual([]);
    expect(kid.ok).toBe(true);
  });

  test("the helpers: the URL's rules, the kept file name, the root folder", () => {
    expect(downloadUrlProblem("https://objects.githubusercontent.com/x?token=a@b")).toBeNull();
    // An `@` in the path (an npm scope, a version) is fine, in the validator and in the schema the JSON Schema is made from.
    const scoped = { ...good, url: "https://cdn.jsdelivr.net/npm/@scope/pkg@1.2.3/x.tgz", unpack: "tar.gz" };
    expect(codes({ editor: scoped })).toEqual([]);
    expect(DownloadSchema.safeParse(scoped).success).toBe(true);
    expect(downloadFileName("https://x.example/a/engine%20v1.wasm?x=1")).toBe("engine v1.wasm");
    expect(downloadRoot("dist/web/")).toBe("dist/web");
  });
});

describe("a download's platform", () => {
  test("platform names one platform or a list; anything else is refused by name", () => {
    expect(codes({ ffmpeg: { ...good, platform: "linux-x64" }, deno: { ...good, platform: ["darwin-arm64", "windows-x64"] } })).toEqual([]);
    for (const platform of ["macos", ["linux-x64", "linux-x64"], [], ["linux-x64", "amiga"], 7]) expect([platform, codes({ ffmpeg: { ...good, platform } })]).toEqual([platform, ["download_platform_invalid"]]);
  });

  test("at most 8 on one platform: 9 split across platforms pass, 9 on one (or 8 plus one for every platform) are refused", () => {
    const split = Object.fromEntries([...Array.from({ length: 8 }, (_, i) => [`mac${i}`, { ...good, platform: "darwin-arm64" }]), ...Array.from({ length: 8 }, (_, i) => [`lin${i}`, { ...good, platform: "linux-x64" }])]);
    expect(codes(split)).toEqual([]);
    const crowded = { ...split, everywhere: good };
    const r = errors(crowded);
    console.log(`evidence: 8 per platform plus one for all: ${r[0]?.code}: ${r[0]?.message}`);
    expect(r.map((i) => i.code)).toEqual(["downloads_too_many"]);
    expect(r[0]!.message).toContain("8 downloads on one platform");
  });

  test("the OK card names only this computer's downloads", () => {
    const m = { downloads: { win: { ...good, title: "the Windows build", platform: "windows-x64" }, mac: { ...good, title: "the Mac build", platform: "darwin-arm64" }, all: { ...good, title: "the shared part" } } } as never;
    const mac = downloadOkLines(m, "darwin-arm64");
    console.log(`evidence: the OK card on darwin-arm64 says: ${mac.join(" / ")}`);
    expect(mac.map((l) => /^It downloads "([^"]+)"/.exec(l)?.[1])).toEqual(["the Mac build", "the shared part"]);
    expect(downloadOkLines(m)).toHaveLength(3);
    // For an OS's every platform (a card written for another computer): its downloads, and the shared ones.
    expect(downloadOkLines(m, ["windows-x64"]).map((l) => /^It downloads "([^"]+)"/.exec(l)?.[1])).toEqual(["the Windows build", "the shared part"]);
  });

  test("list is in both halves with no capability", () => {
    expect(API_CALLS["downloads.list"]).toEqual({ where: "both" });
  });
});

describe("the OK card", () => {
  test("one line per download: its title or name, its size, its host, fetched when first needed and checked", () => {
    const r = validateManifest(manifest({ editor: { ...good, title: "the editor" }, engine: { ...good, url: "https://cdn.example.org/engine.wasm", unpack: "none", size: 300_000 } }), { folderName: "office" });
    const lines = describeOk(r);
    expect(lines).toContain('It downloads "the editor" (about 14 MB) from github.com when it first needs it, checked against the hash in its manifest.');
    expect(lines).toContain('It downloads "engine" (about 300 KB) from cdn.example.org when it first needs it, checked against the hash in its manifest.');
    expect(downloadOkLines(undefined)).toEqual([]);
    expect(describeOk(validateManifest(manifest(undefined), { folderName: "office" })).some((l) => l.startsWith("It downloads"))).toBe(false);
  });

  test("a title is shown as one plain line", () => {
    const lines = downloadOkLines({ downloads: { editor: { ...good, title: { en: "Ed‮itor\nnow" } } } } as never);
    expect(lines).toEqual(['It downloads "Ed itor now" (about 14 MB) from github.com when it first needs it, checked against the hash in its manifest.']);
    expect(downloadSizeWords(44_040_192)).toBe("about 44 MB");
  });
});

describe("a page's fetch", () => {
  test("a page's fetch of a download that takes longer than one layer call resolves when it is ready", async () => {
    const states = ["fetching", "fetching", "ready"];
    const asked: string[] = [];
    const call = async (path: string) => {
      asked.push(path);
      if (path === "downloads.fetch") throw new Error("plugin.layer.call timed out after 30000 ms");
      const state = states.shift()!;
      return state === "ready" ? { state, size: 10, base: "/_x/office/editor/" } : { state, size: 10, got: 4 };
    };
    const out = await fetchUntilReady(call, "editor", { sleep: async () => undefined });
    console.log(`evidence: page fetch past one layer call resolved ${JSON.stringify(out)} after ${asked.join(", ")}`);
    expect(out).toEqual({ base: "/_x/office/editor/" });
    expect(asked).toEqual(["downloads.fetch", "downloads.status", "downloads.status", "downloads.status"]);
  });

  test("it rejects with the reason when the download failed, and with the call's own error when nothing is going", async () => {
    const failed = async (path: string) => { if (path === "downloads.fetch") throw new Error("timed out"); return { state: "failed", size: 10, error: "it answered 404" }; };
    expect(await fetchUntilReady(failed, "editor").then(() => "ok", (e: Error) => e.message)).toBe("it answered 404");
    const refused = async (path: string) => { if (path === "downloads.fetch") throw new Error("office's manifest names no download \"x\""); throw new Error("no such download"); };
    expect(await fetchUntilReady(refused, "x").then(() => "ok", (e: Error) => e.message)).toBe("office's manifest names no download \"x\"");
    const quick = async () => ({ base: "/_x/office/editor/" });
    expect(await fetchUntilReady(quick, "editor")).toEqual({ base: "/_x/office/editor/" });
  });
});

describe("a page's import of a download's module", () => {
  const ORIGIN = "moss-plugin://office";
  const BASE = "/_x/office/editor/";
  const ready = async (path: string) => (path === "downloads.fetch" ? { base: BASE } : { state: "ready", size: 1, base: BASE });
  const why = (p: Promise<unknown>) => p.then(() => "imported", (e: Error) => e.message);

  test("a ready download's module is imported and its export is called; its URL stays under its base on the part's origin", async () => {
    const loaded: string[] = [];
    const load = async (url: string) => { loaded.push(url); return { default: (n: number) => n * 2 } as Record<string, unknown>; };
    const mod = await importFromDownload(ready, "editor", "pkg/gridcraft-web-1a2b.js", { origin: ORIGIN, load });
    const out = (mod!.default as (n: number) => number)(21);
    console.log(`evidence: imported ${loaded[0]} and its export answered ${out}`);
    expect(loaded).toEqual(["moss-plugin://office/_x/office/editor/pkg/gridcraft-web-1a2b.js"]);
    expect(out).toBe(42);
    expect(downloadModuleUrl(ORIGIN, BASE, "a.mjs")).toBe("moss-plugin://office/_x/office/editor/a.mjs");
  });

  test("`..`, an absolute URL, `?x`, a non-js file and a not-ready download are each refused, with the reason; nothing is loaded", async () => {
    const loaded: string[] = [];
    const load = async (url: string) => { loaded.push(url); return {}; };
    const o = { origin: ORIGIN, load };
    const dots = await why(importFromDownload(ready, "editor", "../other/x.js", o));
    const abs = await why(importFromDownload(ready, "editor", "https://evil.example/x.js", o));
    const rooted = await why(importFromDownload(ready, "editor", "/_x/other/editor/x.js", o));
    const query = await why(importFromDownload(ready, "editor", "x.js?x", o));
    const notJs = await why(importFromDownload(ready, "editor", "engine.wasm", o));
    const notReady = await why(importFromDownload(async (p) => { if (p === "downloads.fetch") throw new Error("timed out"); return { state: "failed", size: 1, error: "it answered 404" }; }, "editor", "x.js", o));
    const other = await why(importFromDownload(async () => { throw new Error('office\'s manifest names no download "theirs"'); }, "theirs", "x.js", o));
    console.log(`evidence: import refused: ..: ${dots} | absolute: ${abs} | ?x: ${query} | wasm: ${notJs} | not ready: ${notReady} | another's: ${other}`);
    expect(dots).toContain("has an empty, . or .. part");
    expect(abs).toContain("holds a character");
    expect(rooted).toContain("is absolute");
    expect(query).toContain("holds a character");
    expect(notJs).toContain("isn't a .js or .mjs file");
    expect(notReady).toBe("it answered 404");
    expect(other).toBe('office\'s manifest names no download "theirs"');
    expect(loaded).toEqual([]);
    expect(() => downloadModuleUrl(ORIGIN, "/_x/office/editor/../", "x.js")).toThrow("isn't one MOSS serves");
  });

  /** A frame as a layer's document has one, structurally: its document records the scripts added to it. */
  function frameOf(own: object, o: { src?: string; url?: string; origin?: string; fail?: boolean } = {}) {
    const added: { type: string; src: string }[] = [];
    const win = { origin: o.origin ?? ORIGIN, mochiDesktop: undefined as unknown };
    const doc = {
      URL: o.url ?? "about:blank",
      createElement: () => {
        const listeners: Record<string, () => void> = {};
        return { type: "", src: "", addEventListener: (t: "load" | "error", fn: () => void) => { listeners[t] = fn; }, listeners };
      },
      head: {
        appendChild: (n: { type: string; src: string; listeners: Record<string, () => void> }) => {
          added.push({ type: n.type, src: n.src });
          // The module runs in the frame's realm: here, it sets a value on the frame's window, then loads.
          queueMicrotask(() => { if (o.fail) n.listeners.error?.(); else { win.mochiDesktop = { booted: true }; n.listeners.load?.(); } });
        },
      },
    };
    return { frame: { ownerDocument: own, getAttribute: (k: string) => (k === "src" ? o.src ?? null : null), contentWindow: win, contentDocument: doc }, added, win };
  }

  test("with { frame }: a module script runs in the child frame and sets a value on the frame's window", async () => {
    const own = {};
    const { frame, added, win } = frameOf(own);
    const out = await importFromDownload(ready, "editor", "assets/index-9f8e.js", { origin: ORIGIN, document: own, frame, load: async () => { throw new Error("not in the part's realm"); } });
    console.log(`evidence: frame import added ${JSON.stringify(added)} and the frame's window has ${JSON.stringify(win.mochiDesktop)}`);
    expect(out).toBeUndefined();
    expect(added).toEqual([{ type: "module", src: "moss-plugin://office/_x/office/editor/assets/index-9f8e.js" }]);
    expect(win.mochiDesktop).toEqual({ booted: true });
    expect(await why(importFromDownload(ready, "editor", "assets/x.js", { origin: ORIGIN, document: own, frame: frameOf(own, { fail: true }).frame, load: async () => ({}) }))).toContain("didn't load in the frame");
  });

  test("with { frame }: a frame from another document, one with a src, or one on another origin is refused before anything is fetched", async () => {
    const own = {};
    let fetched = 0;
    const counting = async (p: string) => { fetched++; return ready(p); };
    const load = async () => ({});
    const foreign = await why(importFromDownload(counting, "editor", "a.js", { origin: ORIGIN, document: own, frame: frameOf({}).frame, load }));
    const withSrc = await why(importFromDownload(counting, "editor", "a.js", { origin: ORIGIN, document: own, frame: frameOf(own, { src: "https://evil.example/" }).frame, load }));
    const navigated = await why(importFromDownload(counting, "editor", "a.js", { origin: ORIGIN, document: own, frame: frameOf(own, { url: "moss-plugin://office/x" }).frame, load }));
    const otherOrigin = await why(importFromDownload(counting, "editor", "a.js", { origin: ORIGIN, document: own, frame: frameOf(own, { origin: "null" }).frame, load }));
    const notFrame = await why(importFromDownload(counting, "editor", "a.js", { origin: ORIGIN, document: own, frame: { nodeName: "DIV" }, load }));
    console.log(`evidence: frame refused: another document: ${foreign} | src: ${withSrc} | another origin: ${otherOrigin}`);
    expect(foreign).toContain("isn't a frame of this part's own document");
    expect(withSrc).toContain("has a src or srcdoc");
    expect(navigated).toContain("isn't about:blank");
    expect(otherOrigin).toContain("isn't on this part's own origin");
    expect(notFrame).toContain("isn't a frame");
    expect(fetched).toBe(0);
  });
});

describe("the SDK's fake API", () => {
  test("has downloads: absent by default, fetch and read name what they lack, and a test can hand its own", async () => {
    const { fakeApi } = await import("../src/ui/testing");
    const api = fakeApi();
    expect(await api.downloads.status("editor")).toEqual({ state: "absent", size: 0 });
    expect(await api.downloads.fetch("editor").then(() => "ok", (e: Error) => e.message)).toBe("the fake API has no downloads.fetch");
    expect(await api.downloads.read("editor", "index.html", { encoding: "utf8" }).then(() => "ok", (e: Error) => e.message)).toBe("the fake API has no downloads.read");
    expect(await api.downloads.import("editor", "glue.js").then(() => "ok", (e: Error) => e.message)).toBe("the fake API has no downloads.import");
    const mine = fakeApi({ downloads: { list: async () => ["editor"], status: async () => ({ state: "ready", size: 3, base: "/_x/test.plugin/editor/" }), fetch: async () => ({ base: "/_x/test.plugin/editor/" }), read: (async () => "<p>") as never, program: async () => ({ path: "/x", dir: "/" }), import: (async () => ({})) as never } });
    expect(await mine.downloads.fetch("editor")).toEqual({ base: "/_x/test.plugin/editor/" });
  });
});

describe("the API catalog", () => {
  test("status and fetch are in both halves with no capability, and components have them", () => {
    expect(API_CALLS["downloads.status"]).toEqual({ where: "both" });
    expect(API_CALLS["downloads.fetch"]).toEqual({ where: "both" });
    expect(COMPONENT_CALLS.has("downloads.status")).toBe(true);
    expect(COMPONENT_CALLS.has("downloads.fetch")).toBe(true);
    // `read` is a host half's own read (any kind of file, HTML included), never a component's.
    expect(API_CALLS["downloads.read"]).toEqual({ where: "host" });
    expect(COMPONENT_CALLS.has("downloads.read")).toBe(false);
    // A program of its own download: a host half in a process of its own (the core refuses one without `programs`).
    expect(API_CALLS["downloads.program"]).toEqual({ where: "own" });
    expect(COMPONENT_CALLS.has("downloads.program")).toBe(false);
    // `import` is a component's, made in its layer by the SDK (a host half has `read`).
    expect(API_CALLS["downloads.import"]).toEqual({ where: "ui" });
    expect(COMPONENT_CALLS.has("downloads.import")).toBe(true);
  });
});
