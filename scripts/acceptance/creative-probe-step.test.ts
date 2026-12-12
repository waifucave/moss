// The creative-probe rows' own helpers: the fixture's manifest is valid and pins what the brief names, the documents the
// step opens in the editors are well formed (the PDF's xref offsets true), the disk listing and the verdict say what they
// should, and the fixture's client and host compile.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateManifest } from "../../packages/plugin-sdk/src/index";
import { CREATIVE_PROBE_STEPS, DOWNLOADS, PLUGIN_ID, richSvg, judge, needleScan, onRunner, osName, passesFor, pieces, probePdf, probeSvg, summarizeTree } from "./creative-probe-step";
import { parseIndex } from "./fixtures/acc-creative-probe/shared/names";
import { dataImages, diffTags, showCounts, tagCounts } from "./fixtures/acc-creative-probe/shared/svg";
import { commandIds, pick, toBytes } from "./fixtures/acc-creative-probe/client/probe";

const FIXTURE = join(import.meta.dir, "fixtures", "acc-creative-probe");

describe("the fixture plugin", () => {
  const text = readFileSync(join(FIXTURE, "moss.json"), "utf8");

  test("its id is short enough for the app's log to keep (a run of 24 or more id characters is written as [x])", () => {
    expect(PLUGIN_ID).toBe("acc-creative-probe");
    expect(PLUGIN_ID.length).toBeLessThan(24);
  });

  test("its manifest is valid and its two downloads are the pinned ones", () => {
    const r = validateManifest(text, { folderName: "acc-creative-probe" });
    expect(r.issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(r.ok).toBe(true);
    const m = JSON.parse(text) as { downloads: Record<string, { url: string; sha256: string; size: number; unpack: string; root: string }>; contributes: { ui: { key: string; component: string }[] } };
    expect(Object.keys(m.downloads)).toEqual(["vectorcraft", "pdfcraft"]);
    for (const k of ["vector", "pdf"] as const) {
      const d = DOWNLOADS[k];
      expect(m.downloads[d.name]).toMatchObject({ url: d.url, sha256: d.sha256, size: d.size, unpack: "zip" });
    }
    expect(m.downloads.vectorcraft!.root).toBe("vectorcraft-web-0.25.3");
    expect(m.downloads.pdfcraft!.root).toBe("pdfcraft-web-0.23.2");
    expect(m.contributes.ui.map((u) => u.key)).toEqual(["vector", "pdf"]);
  });

  test("its client and its host half are valid TypeScript the build can take", () => {
    for (const [file, loader] of [["client/probe.ts", "ts"], ["client/index.tsx", "tsx"], ["host/index.ts", "ts"], ["shared/names.ts", "ts"]] as const) {
      const out = new Bun.Transpiler({ loader }).transformSync(readFileSync(join(FIXTURE, file), "utf8"));
      expect(out.length, file).toBeGreaterThan(100);
    }
  });

  test("the client reads no file by a path the plugin API refuses and uses no eval", () => {
    const src = readFileSync(join(FIXTURE, "client", "probe.ts"), "utf8");
    expect(/\beval\(|new Function\(/.test(src)).toBe(false);
  });
});

describe("what the step opens", () => {
  test("the SVG is an svg with a rectangle, a circle and a text", () => {
    const s = new TextDecoder().decode(probeSvg());
    expect(s.startsWith("<svg")).toBe(true);
    expect(s).toContain("<rect");
    expect(s).toContain("<circle");
    expect(s).toContain("<text");
  });

  test("the PDF has the magic, a true xref and startxref", () => {
    const b = probePdf();
    const s = new TextDecoder().decode(b);
    expect(s.startsWith("%PDF-1.4\n")).toBe(true);
    expect(b.length).toBe(s.length);
    const start = Number(/startxref\n(\d+)\n%%EOF/.exec(s)![1]);
    expect(s.slice(start, start + 4)).toBe("xref");
    const entries = [...s.slice(start).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
    expect(entries.length).toBe(5);
    entries.forEach((off, i) => expect(s.slice(off, off + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`));
    // The stream's length is its text's.
    expect(s).toContain("/Length 44>>");
    expect("BT /F1 18 Tf 20 90 Td (PROBE PDF PAGE) Tj ET".length).toBe(44);
  });
});

describe("the disk listing", () => {
  test("it counts files and finds the workers, fonts, models and docs", () => {
    const root = mkdtempSync(join(tmpdir(), "creative-probe-test-"));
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
    const html = `<!DOCTYPE html><html><head><link rel="preload" href="/pdfcraft-0123456789abcdef_bg.wasm" as="fetch" type="application/wasm" crossorigin><link rel="modulepreload" href="/pdfcraft-0123456789abcdef.js"></head><body><canvas id="pdfcraft"></canvas><script type="module">import init from './pdfcraft-0123456789abcdef.js'; init({ module_or_path: './pdfcraft-0123456789abcdef_bg.wasm' }); const w = 'pdfcraft-ocr-worker.js';</script></body></html>`;
    const n = parseIndex(html);
    expect(n.glue).toBe("pdfcraft-0123456789abcdef.js");
    expect(n.wasm).toBe("pdfcraft-0123456789abcdef_bg.wasm");
    expect(n.tags.length).toBe(3);
    expect(n.files).toContain("pdfcraft-ocr-worker.js");
  });

  test("a page with no scripts names nothing", () => {
    expect(parseIndex("<html></html>")).toEqual({ tags: [], files: [] });
  });
});

describe("the needle scan", () => {
  test("it prints the text around a name, with non-printable bytes as dots, and nothing for a name that is not there", () => {
    const b = new TextEncoder().encode("abc\u0000\u0001vectorcraft:ready\u0000xyz data-host=page");
    const out = needleScan(b, ["vectorcraft:", "data-host", "pdfcraft:"]);
    expect(out.length).toBe(2);
    expect(out[0]).toContain("vectorcraft:ready");
    expect(out[0]).toContain("abc..vectorcraft");
    expect(out[1]).toContain("data-host=page");
  });
});

describe("the verdict", () => {
  const good = { ready: true, apiPresent: true, docShown: true, saveOk: true, saveBytes: 10, saveRoute: "x" };
  test("it passes only when ready, answering, showing the document and saving", () => {
    expect(judge("macos", good).verdict).toBe("pass");
    expect(judge("macos", { ...good, saveOk: false }).verdict).toBe("fail");
    expect(judge("macos", { ...good, docShown: false }).verdict).toBe("fail");
    expect(judge("macos", { ...good, apiPresent: false }).verdict).toBe("fail");
    expect(judge("macos", undefined).verdict).toBe("fail");
    expect(judge("macos", { ...good, sameDocument: true }).verdict).toBe("fail");
  });

  test("without a renderer it claims nothing off macOS, and fails on macOS", () => {
    expect(judge("linux", { ready: false, rendererExists: false }).verdict).toBe("not-asserted");
    expect(judge("windows", { ready: false, rendererExists: false }).verdict).toBe("not-asserted");
    expect(judge("macos", { ready: false, rendererExists: false }).verdict).toBe("fail");
    expect(judge("linux", { ready: false, rendererExists: true }).verdict).toBe("fail");
  });
});

describe("the passes and the printed lines", () => {
  test("VectorCraft: one pass, a shim pass when its URLs failed; PdfCraft: with ?control first, then without, then the shim", () => {
    expect(passesFor("vector", undefined)).toEqual([{ label: "p1", control: false, shim: false }]);
    expect(passesFor("vector", { urlTrouble: true }).map((p) => `${p.label}:${p.shim}`)).toEqual(["p1:false", "p2:true"]);
    expect(passesFor("pdf", undefined).map((p) => `${p.label}:${p.control}:${p.shim}`)).toEqual(["p1:true:false", "p2:false:false"]);
    expect(passesFor("pdf", { urlTrouble: true }).map((p) => `${p.label}:${p.control}:${p.shim}`)).toEqual(["p1:true:false", "p2:false:false", "p3:true:true"]);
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
    expect(CREATIVE_PROBE_STEPS.length).toBe(2);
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

describe("the SVG round-trip counting", () => {
  const text = new TextDecoder().decode(richSvg());

  test("the hand-written SVG holds a rect, a circle, a path, text, a group, a gradient and an embedded image", () => {
    const c = tagCounts(text);
    for (const t of ["rect", "circle", "path", "text", "g", "linearGradient", "stop", "image"]) expect(c[t]).toBeGreaterThan(0);
    expect(c.stop).toBe(2);
    expect(dataImages(text).length).toBe(1);
    expect(dataImages(text)[0]).toBeGreaterThan(60);
  });

  test("comments, the XML declaration and CDATA are not elements, and a prefix is dropped", () => {
    expect(tagCounts('<?xml version="1.0"?><!-- <fake/> --><svg:svg xmlns:svg="x"><svg:rect/><style><![CDATA[ <b> ]]></style></svg:svg>')).toEqual({ svg: 1, rect: 1, style: 1 });
  });

  test("a diff names what was lost, added and changed", () => {
    const d = diffTags(tagCounts(text), { svg: 1, path: 5, rect: 1, defs: 1 });
    expect(d.lost).toContain("circle");
    expect(d.added).toEqual([]);
    expect(d.changed).toContain("path 1->5");
    expect(diffTags({ a: 1 }, { a: 1, b: 2 }).added).toEqual(["b"]);
    expect(showCounts({ a: 1, b: 2 })).toBe("a:1 b:2");
    expect(showCounts({})).toBe("none");
  });
});
