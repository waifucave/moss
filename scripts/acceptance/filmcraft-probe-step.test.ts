// The filmcraft-probe row's own helpers: the fixture's manifest is valid and pins what the brief names, the pictures the step opens
// are well formed (PNG, BMP and TIFF read back to the pixels they were made from), the disk listing and the verdict say what they
// should, and the fixture's client and host compile.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { validateManifest } from "../../packages/plugin-sdk/src/index";
import { DOWNLOADS, FILMCRAFT_PROBE_STEPS, PLUGIN_ID, judge, needleScan, onRunner, osName, passesFor, pieces, probeBmp, probeOra, makeClip, pickBusiest, sampleProcesses, probePixel, probePng, probePngOf, probePsd, probeTiff, shotSummary, summarizeTree } from "./filmcraft-probe-step";
import { findChrome } from "./filmcraft-outside";
import { parseIndex } from "./fixtures/acc-film-probe/shared/names";
import { commandIds, comparePx, fcprojDiff, fcprojFacts, magicOf, oraLayerFiles, pixelsOf, pick, psdLayerCount, summarize, toBytes, zipNames } from "./fixtures/acc-film-probe/client/probe";

const FIXTURE = join(import.meta.dir, "fixtures", "acc-film-probe");

describe("the fixture plugin", () => {
  const text = readFileSync(join(FIXTURE, "moss.json"), "utf8");

  test("its id is short enough for the app's log to keep (a run of 24 or more id characters is written as [x])", () => {
    expect(PLUGIN_ID).toBe("acc-film-probe");
    expect(PLUGIN_ID.length).toBeLessThan(24);
  });

  test("its manifest is valid and its one download is the pinned one (the release's own SHA256SUMS.txt line)", () => {
    const r = validateManifest(text, { folderName: "acc-film-probe" });
    expect(r.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(r.ok).toBe(true);
    const m = JSON.parse(text) as { downloads: Record<string, { url: string; sha256: string; size: number; unpack: string; root: string }>; contributes: { ui: { key: string; component: string }[] } };
    expect(Object.keys(m.downloads)).toEqual(["filmcraft"]);
    const d = DOWNLOADS.film;
    expect(m.downloads[d.name]).toMatchObject({ url: d.url, sha256: d.sha256, size: d.size, unpack: "zip" });
    expect(d.sha256).toBe("76ac2218397c3a1452dd3b9c7f434be1040820e9d4eff0d6c25f272276200854");
    expect(d.size).toBe(23528275);
    expect(m.downloads.filmcraft!.root).toBe("filmcraft-web-0.21.1");
    expect(m.contributes.ui.map((u) => u.key)).toEqual(["film"]);
  });

  test("its client and its host half are valid TypeScript the build can take", () => {
    for (const [file, loader] of [["client/probe.ts", "ts"], ["client/index.tsx", "tsx"], ["host/index.ts", "ts"], ["shared/names.ts", "ts"]] as const) {
      const out = new Bun.Transpiler({ loader }).transformSync(readFileSync(join(FIXTURE, file), "utf8"));
      expect(out.length, file).toBeGreaterThan(100);
    }
  });

  test("the client uses no eval", () => {
    const src = readFileSync(join(FIXTURE, "client", "probe.ts"), "utf8");
    expect(/\beval\(|new Function\(/.test(src)).toBe(false);
  });
});

describe("what the step opens", () => {
  test("the PNG's chunks have true CRCs and its pixels read back to the ones it was made from", () => {
    const b = probePng();
    expect(magicOf(b)).toBe("png");
    const v = new DataView(b.buffer, b.byteOffset);
    let at = 8;
    const idat: Uint8Array[] = [];
    const types: string[] = [];
    while (at < b.length) {
      const len = v.getUint32(at);
      const type = String.fromCharCode(...b.subarray(at + 4, at + 8));
      types.push(type);
      if (type === "IDAT") idat.push(b.subarray(at + 8, at + 8 + len));
      // The CRC (the zlib one is not in every runtime: it is computed here the long way).
      let c = 0xffffffff;
      for (const x of b.subarray(at + 4, at + 8 + len)) {
        c ^= x;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      expect(v.getUint32(at + 8 + len)).toBe((c ^ 0xffffffff) >>> 0);
      at += 12 + len;
    }
    expect(types).toEqual(["IHDR", "IDAT", "IEND"]);
    expect([v.getUint32(16), v.getUint32(20)]).toEqual([96, 64]);
    const raw = inflateSync(Buffer.concat(idat));
    expect(raw.length).toBe((96 * 4 + 1) * 64);
    for (const [x, y] of [[0, 0], [95, 0], [0, 63], [30, 20], [70, 40]] as const) {
      expect(Array.from(raw.subarray(y * 385 + 1 + x * 4, y * 385 + 1 + x * 4 + 4))).toEqual(probePixel(x, y));
    }
    // The picture has both opaque and partly transparent pixels, and many colours.
    const alphas = new Set<number>();
    const colours = new Set<string>();
    for (let y = 0; y < 64; y++) for (let x = 0; x < 96; x++) { const p = probePixel(x, y); alphas.add(p[3]); colours.add(p.join(",")); }
    expect(alphas.has(255)).toBe(true);
    expect([...alphas].some((a) => a < 255)).toBe(true);
    expect(colours.size).toBeGreaterThan(500);
  });

  test("the BMP and the TIFF have their magic, sizes and a true strip", () => {
    const bmp = probeBmp();
    expect(magicOf(bmp)).toBe("bmp");
    const bv = new DataView(bmp.buffer, bmp.byteOffset);
    expect(bv.getUint32(2, true)).toBe(bmp.length);
    expect([bv.getInt32(18, true), bv.getInt32(22, true), bv.getUint16(28, true)]).toEqual([96, 64, 24]);
    const tiff = probeTiff();
    expect(magicOf(tiff)).toBe("tiff");
    const tv = new DataView(tiff.buffer, tiff.byteOffset);
    const n = tv.getUint16(8, true);
    const tags = new Map<number, number>();
    for (let i = 0; i < n; i++) tags.set(tv.getUint16(10 + i * 12, true), tv.getUint32(10 + i * 12 + 8, true));
    expect(tags.get(256)).toBe(96);
    expect(tags.get(257)).toBe(64);
    expect(tags.get(279)).toBe(96 * 64 * 3);
    expect(tags.get(273)! + tags.get(279)!).toBe(tiff.length);
    // The first pixel (opaque red) as the strip holds it.
    expect(Array.from(tiff.subarray(tags.get(273)!, tags.get(273)! + 3))).toEqual([255, 0, 0]);
  });

  test("the file types are told by their first bytes", () => {
    const t = (...b: number[]) => magicOf(Uint8Array.from(b));
    expect(t(0xff, 0xd8, 0xff, 0xe0)).toBe("jpeg");
    expect(magicOf(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 "))).toBe("webp");
    expect(magicOf(new TextEncoder().encode("8BPS\0\x01"))).toBe("psd");
    expect(magicOf(new TextEncoder().encode("%PDF-1.7"))).toBe("pdf");
    expect(magicOf(new TextEncoder().encode("\0\0\0\x1cftypavif"))).toBe("avif");
    expect(magicOf(new TextEncoder().encode("\0\0\0\x18ftypheic"))).toBe("heic");
    expect(magicOf(new TextEncoder().encode("<?xml version=\"1.0\"?><svg/>"))).toBe("svg");
    expect(magicOf(new TextEncoder().encode("PK\x03\x04"))).toBe("zip");
    expect(magicOf(new TextEncoder().encode("nothing known"))).toBe("");
  });

  test("an inspect answer is summarised by title, size and layers, wherever they sit", () => {
    expect(summarize({ fileInfoTitle: "a.png", width: 96, height: 64, layers: [{}, {}] })).toContain("title=\"a.png\" size=96x64 layers=2");
    expect(summarize({ doc: { title: "b", layers: [] } })).toContain("layers=0");
    expect(summarize({})).toContain("layers=?");
    expect(summarize("ERROR no document open")).toBe("ERROR no document open");
  });
});

describe("the disk listing", () => {
  test("it counts files and finds the workers, fonts, models and docs", () => {
    const root = mkdtempSync(join(tmpdir(), "filmcraft-probe-test-"));
    try {
      for (const [p, body] of Object.entries({ "index.html": "<html></html>", "app-0123456789abcdef.js": "x", "app-0123456789abcdef_bg.wasm": "yy", "app-plugin-worker.js": "zzz", "fonts/ab12/Inter.ttf": "f", "models/det.onnx": "mm", "docs/web-embed.md": "# embed" })) {
        mkdirSync(join(root, p, ".."), { recursive: true });
        writeFileSync(join(root, p), body);
      }
      const t = summarizeTree(root);
      expect(t.files).toBe(7);
      expect(t.dirs).toBe(4);
      expect(t.worker).toEqual(["app-plugin-worker.js(3)"]);
      expect(t.fonts).toEqual(["fonts/ab12/Inter.ttf(1)"]);
      expect(t.models).toEqual(["models/det.onnx(2)"]);
      expect(t.onnx).toEqual(["models/det.onnx(2)"]);
      expect(t.docs).toEqual(["docs/web-embed.md(7)"]);
      expect(t.top).toContain("fonts/(1)");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("what index.html names", () => {
  test("a trunk-style page: the hashed glue and its wasm are found, the workers are not taken for them", () => {
    const html = `<!DOCTYPE html><html><head><link rel="preload" href="/filmcraft-0123456789abcdef_bg.wasm" as="fetch" type="application/wasm" crossorigin><link rel="modulepreload" href="/filmcraft-0123456789abcdef.js"></head><body><canvas id="filmcraft"></canvas><script type="module">import init from './filmcraft-0123456789abcdef.js'; init({ module_or_path: './filmcraft-0123456789abcdef_bg.wasm' }); const w = 'filmcraft-ocr-worker.js';</script></body></html>`;
    const n = parseIndex(html);
    expect(n.glue).toBe("filmcraft-0123456789abcdef.js");
    expect(n.wasm).toBe("filmcraft-0123456789abcdef_bg.wasm");
    expect(n.tags.length).toBe(3);
    expect(n.files).toContain("filmcraft-ocr-worker.js");
  });

  test("the page's canvases are named by id, and whether they say they are for a page host", () => {
    expect(parseIndex('<canvas id="filmcraft_canvas"></canvas><canvas data-host="page" id="b"></canvas><canvas></canvas>').canvases).toEqual(["filmcraft_canvas", "b[data-host]", "(no id)"]);
  });

  test("a trunk-style boot page: the boot module and its wasm are the glue and the wasm, the canvas is named", () => {
    const html = '<!DOCTYPE html><canvas id="filmcraft_canvas"></canvas><div id="filmcraft_loading"></div><link rel="modulepreload" href="./filmcraft-web-boot-0123456789abcdef.js"><script type="module">import init from "./filmcraft-web-boot-0123456789abcdef.js"; init({ module_or_path: "./filmcraft-web-boot-0123456789abcdef_bg.wasm" });</script>';
    const n = parseIndex(html);
    expect(n.glue).toBe("filmcraft-web-boot-0123456789abcdef.js");
    expect(n.wasm).toBe("filmcraft-web-boot-0123456789abcdef_bg.wasm");
    expect(n.canvases).toEqual(["filmcraft_canvas"]);
  });

  test("a page with no scripts names nothing", () => {
    expect(parseIndex("<html></html>")).toEqual({ tags: [], files: [] });
  });
});

describe("the needle scan", () => {
  test("it prints the text around a name, with non-printable bytes as dots, and nothing for a name that is not there", () => {
    const b = new TextEncoder().encode("abc\u0000\u0001filmcraft:ready\u0000xyz data-host=page");
    const out = needleScan(b, ["filmcraft:", "data-host", "gimpcraft:"]);
    expect(out.length).toBe(2);
    expect(out[0]).toContain("filmcraft:ready");
    expect(out[0]).toContain("abc..filmcraft");
    expect(out[1]).toContain("data-host=page");
  });
});

describe("the verdict", () => {
  const good = { ready: true, apiPresent: true, docShown: true, saveOk: true, saveBytes: 10, saveFormat: "zip", saveRoute: "x" };
  test("it fails only when the probe itself went wrong: what the editor does is a fact, not a failure", () => {
    expect(judge("macos", good).verdict).toBe("pass");
    expect(judge("macos", { ...good, saveOk: false }).why).toContain("no project saved");
    expect(judge("macos", { ...good, apiPresent: false }).why).toContain("API absent");
    expect(judge("macos", { ready: false, rendererExists: true }).verdict).toBe("not-asserted");
    expect(judge("macos", undefined).verdict).toBe("fail");
    expect(judge("macos", { ...good, sameDocument: true }).verdict).toBe("fail");
  });

  test("without a renderer it claims nothing off macOS, and fails on macOS", () => {
    expect(judge("linux", { ready: false, rendererExists: false }).verdict).toBe("not-asserted");
    expect(judge("windows", { ready: false, rendererExists: false }).verdict).toBe("not-asserted");
    expect(judge("macos", { ready: false, rendererExists: false }).verdict).toBe("fail");
  });
});

describe("the passes and the printed lines", () => {
  test("the page as shipped, then a fresh document with the shim that opens the saved project; ?webgl only when p1 did not start", () => {
    const sig = (l: unknown[]) => (l as ReturnType<typeof passesFor>).map((p) => `${p.label}:${p.shim}:${p.reopen === true}:${p.webgl === true}`);
    expect(sig(passesFor("film", []))).toEqual(["p1:false:false:false", "p2:true:true:false"]);
    expect(sig(passesFor("film", [{ ready: true }]))).toEqual(["p1:false:false:false", "p2:true:true:false"]);
    expect(sig(passesFor("film", [{ ready: false, urlTrouble: true }]))).toEqual(["p1:false:false:false", "p3:true:false:true"]);
    expect(sig(passesFor("film", [{ ready: false }]))).toEqual(["p1:false:false:false", "p3:false:false:true"]);
  });

  test("a long line is cut into named pieces; a short one is not", () => {
    expect(pieces("a=b")).toEqual(["a=b"]);
    const p = pieces(`k=${"x".repeat(1300)}`, 600);
    expect(p.length).toBe(3);
    expect(p[0]!.startsWith("k~1/3=")).toBe(true);
    expect(p.map((l) => l.slice(l.indexOf("=") + 1)).join("")).toBe("x".repeat(1300));
  });

  test("the rows run on GitHub's runners only, and name the OS", () => {
    expect(onRunner({ GITHUB_ACTIONS: "true" })).toBe(true);
    expect(onRunner({})).toBe(false);
    expect([osName("darwin"), osName("linux"), osName("win32")]).toEqual(["macos", "linux", "windows"]);
    expect(FILMCRAFT_PROBE_STEPS.length).toBe(1);
  });
});

describe("the client's readers", () => {
  test("bytes are found in bytes, base64, a data URL and a field of an answer", () => {
    expect(Array.from(toBytes(new Uint8Array([1, 2]))!)).toEqual([1, 2]);
    expect(Array.from(toBytes(btoa("AB"))!)).toEqual([65, 66]);
    expect(Array.from(toBytes(`data:image/png;base64,${btoa("AB")}`)!)).toEqual([65, 66]);
    expect(Array.from(toBytes({ png: btoa("AB") })!)).toEqual([65, 66]);
    expect(Array.from(toBytes([1, 2, 3])!)).toEqual([1, 2, 3]);
    expect(toBytes({ nothing: 1 })).toBeUndefined();
  });

  test("command ids come from strings and from objects, and one is chosen from a preference list", () => {
    expect(commandIds(["a.b", { id: "c.d" }, { name: "e.f" }, 3])).toEqual(["a.b", "c.d", "e.f"]);
    expect(commandIds({ commands: [{ command: "x.y" }] })).toEqual(["x.y"]);
    expect(pick(["file.save", "shape.rect.add", "view.zoom"], [/(rect|ellipse).*(add|create)/i, /save/])).toBe("shape.rect.add");
    expect(pick(["view.zoom"], [/save/])).toBeUndefined();
  });
});

describe("the fixtures and the photograph summary", () => {
  test("the ORA holds two layer pictures; the PSD holds two layers", () => {
    expect(oraLayerFiles(probeOra())).toEqual(["data/red.png", "data/blue.png"]);
    expect(zipNames(probeOra())).toContain("stack.xml");
    expect(psdLayerCount(probePsd())).toBe(2);
    expect(psdLayerCount(probePng())).toBeUndefined();
    expect(zipNames(probePng())).toBeUndefined();
  });

  test("a PSD's layer section is as long as it says", () => {
    const b = probePsd();
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const at = 26 + 4 + 4;
    const section = v.getUint32(at);
    const composite = 2 + 3 * 32 * 24;
    expect(at + 4 + section + composite).toBe(b.length);
  });

  test("a photograph is summarised and compared with the last one", () => {
    const a = probePng(8, 8);
    const first = shotSummary(a, undefined);
    expect(first.changed).toBe(-1);
    expect(first.text).toContain("8x8");
    expect(shotSummary(a, a).changed).toBe(0);
    expect(shotSummary(probePngOf(8, 8, [1, 2, 3, 255]), a).changed).toBeGreaterThan(0);
  });
});

describe("the run outside MOSS", () => {
  test("it finds Chrome by an override first, then the usual places, and names what it looked at", () => {
    expect(findChrome("darwin", (p) => p === "/x/chrome", { CHROME_BIN: "/x/chrome" }).path).toBe("/x/chrome");
    expect(findChrome("linux", (p) => p === "/usr/bin/chromium", {}).path).toBe("/usr/bin/chromium");
    const none = findChrome("linux", () => false, {});
    expect(none.path).toBeUndefined();
    expect(none.tried).toContain("/usr/bin/google-chrome");
  });

  test("the comparison functions it sends into the page stand alone as source text", () => {
    // Their source is put in the page as an expression: it must not lean on anything of the module around it.
    const cmp = new Function(`return (${comparePx.toString()})`)() as typeof comparePx;
    expect(cmp({ w: 1, h: 1, px: new Uint8ClampedArray([1, 2, 3, 255]) }, { w: 1, h: 1, px: new Uint8ClampedArray([1, 2, 3, 255]) })).toContain("identical");
    expect(cmp({ w: 1, h: 1, px: new Uint8ClampedArray([1, 2, 3, 255]) }, { w: 1, h: 1, px: new Uint8ClampedArray([9, 2, 3, 255]) })).toContain("opaque pixels: 1/1 differ");
    expect(typeof new Function(`return (${pixelsOf.toString()})`)()).toBe("function");
  });
});

describe("the project file's facts and differences", () => {
  const proj = (extra: object = {}, clips = 1) => new TextEncoder().encode(JSON.stringify({
    format: "filmcraft.project", schema_version: 19, generator: "FilmCraft 0.21.1", view: { open_sequences: [2] },
    project: { name: "Probe", items: { "1": { Media: { path: "../files/clip.mp4" } }, "2": { Sequence: { tracks: [{ clips: Array.from({ length: clips }, (_, i) => ({ start: i * 100, duration: 100 })) }, { clips: [] }] } } }, saved_media_paths: { "1": "/files/clip.mp4" }, ...extra },
  }));

  test("a saved project is told by its schema, items by kind, tracks, clips and media paths", () => {
    const f = fcprojFacts(proj());
    expect(f.ok).toBe(true);
    expect(f.items).toBe(2);
    expect(f.tracks).toBe(2);
    expect(f.clips).toBe(1);
    expect(f.paths).toContain("../files/clip.mp4");
    expect(f.text).toContain("schema=19");
    expect(fcprojFacts(new TextEncoder().encode("not json")).ok).toBe(false);
  });

  test("two saves are the same when only the writer's version and the open tabs differ; a moved clip and a lost clip are named", () => {
    expect(fcprojDiff(proj(), proj()).same).toBe(true);
    const other = JSON.parse(new TextDecoder().decode(proj()));
    other.generator = "FilmCraft 9"; other.view = { open_sequences: [] };
    expect(fcprojDiff(proj(), new TextEncoder().encode(JSON.stringify(other))).same).toBe(true);
    const lost = fcprojDiff(proj({}, 2), proj({}, 1));
    expect(lost.same).toBe(false);
    expect(lost.text).toContain("clips");
  });
});

describe("the test clip and the process memory", () => {
  test("a clip is made by ffmpeg when it is there, and never when it is not (the page then records one)", () => {
    const said: string[] = [];
    expect(makeClip((l) => said.push(l), () => ({ status: 1, error: new Error("spawn ffmpeg ENOENT") }))).toBeUndefined();
    expect(said[0]).toContain("MediaRecorder");
  });

  test("processes are listed by type with their size, the renderer that is largest named, and nothing else printed", async () => {
    const ctx = { cdp: { send: async () => ({ processInfo: [{ type: "browser", id: 1 }, { type: "renderer", id: 2 }, { type: "renderer", id: 3 }, { type: "gpu", id: 4 }] }) } } as unknown as Parameters<typeof sampleProcesses>[0];
    const sizes: Record<number, number> = { 1: 200 * 1024, 2: 900 * 1024, 3: 300 * 1024 };
    const text = await sampleProcesses(ctx, 3, (pid) => sizes[pid]);
    expect(text).toContain("renderer#2=900 MiB");
    expect(text).toContain("THE PAGE'S OWN RENDERER: PAGE-RENDERER renderer#3=300 MiB");
    expect(text).toContain("gpu#4=?");
    expect(text).toContain("largest renderer: renderer#2=900 MiB");
    expect(text).toContain("all processes: 1400 MiB");
  });
});

describe("naming the page's own renderer", () => {
  const p = (id: number, cpuTime: number, type = "renderer") => ({ id, type, cpuTime });
  test("the renderer that spent the page's busy time is named; a tie or an idle table is not", () => {
    expect(pickBusiest([p(1, 10), p(2, 5), p(3, 7)], [p(1, 10.05), p(2, 6.5), p(3, 7.1)], 1.5).id).toBe(2);
    expect(pickBusiest([p(1, 10), p(2, 5)], [p(1, 11.4), p(2, 6.4)], 1.5).id).toBeUndefined();
    expect(pickBusiest([p(1, 10)], [p(1, 10.1)], 1.5).id).toBeUndefined();
    expect(pickBusiest([p(1, 1, "gpu"), p(2, 1)], [p(1, 5, "gpu"), p(2, 2.6)], 1.5).id).toBe(2);
    expect(pickBusiest([], [], 1.5).text).toContain("no renderer");
  });
});
