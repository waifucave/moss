// `downloads` in the manifest: archives the engine fetches for a plugin when it first asks. Each field is checked and
// each refusal named; a child can't carry them; the OK card says what, how big, from where and that it is checked.
import { describe, expect, test } from "bun:test";
import { API_CALLS, COMPONENT_CALLS, DownloadSchema, fetchUntilReady, describeOk, downloadFileName, downloadOkLines, downloadRoot, downloadSizeWords, downloadUrlProblem, validateManifest } from "../src/index";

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

describe("the SDK's fake API", () => {
  test("has downloads: absent by default, fetch and read name what they lack, and a test can hand its own", async () => {
    const { fakeApi } = await import("../src/ui/testing");
    const api = fakeApi();
    expect(await api.downloads.status("editor")).toEqual({ state: "absent", size: 0 });
    expect(await api.downloads.fetch("editor").then(() => "ok", (e: Error) => e.message)).toBe("the fake API has no downloads.fetch");
    expect(await api.downloads.read("editor", "index.html", { encoding: "utf8" }).then(() => "ok", (e: Error) => e.message)).toBe("the fake API has no downloads.read");
    const mine = fakeApi({ downloads: { status: async () => ({ state: "ready", size: 3, base: "/_x/test.plugin/editor/" }), fetch: async () => ({ base: "/_x/test.plugin/editor/" }), read: (async () => "<p>") as never } });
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
  });
});
