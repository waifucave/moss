import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACCEPTANCE_BUILD_LABEL, PREVIEW_BUILD_DEFINE_NAME, PREVIEW_BUILD_LABEL, PREVIEW_ONLY_APP_STRINGS, previewBuildDefine, RELEASE_BUILD_BANNER, RELEASE_BUILD_DEFINE_NAME, RELEASE_BUILD_LABEL, releaseBuildDefine, releaseMarkerProblems, TEST_ONLY_APP_STRINGS, TEST_ONLY_MOSS_APP_STRINGS, TEST_ONLY_CORE_STRINGS, asarFiles, asarMarkerProblems, carriesTestBuild, TEST_BUILD_LABEL, TEST_BUILD_SENTINEL, testBuildDefine, testBuildDefineArg, testBuildMarkerProblems } from "./test-build";
import { verifySealedCore } from "./verify-sealed-core";

const utf8 = (s: string) => new TextEncoder().encode(s);

/** An `app.asar` as Electron packs one: a pickled JSON header (`[4][header size]` then `[payload size][json length][json]`
 *  padded to 4), then each file's bytes at its offset. */
function packAsar(files: Record<string, string>, unpacked: readonly string[] = []): Uint8Array {
  const tree: { files: Record<string, unknown> } = { files: {} };
  const blobs: Uint8Array[] = [];
  let offset = 0;
  for (const [path, text] of Object.entries(files)) {
    const parts = path.split("/");
    let at = tree;
    for (const dir of parts.slice(0, -1)) at = ((at.files[dir] ??= { files: {} }) as typeof tree);
    const bytes = utf8(text);
    if (unpacked.includes(path)) at.files[parts.at(-1)!] = { size: bytes.length, unpacked: true };
    else {
      at.files[parts.at(-1)!] = { size: bytes.length, offset: String(offset) };
      blobs.push(bytes);
      offset += bytes.length;
    }
  }
  const json = utf8(JSON.stringify(tree));
  const padded = Math.ceil(json.length / 4) * 4;
  const header = new Uint8Array(8 + padded);
  new DataView(header.buffer).setUint32(0, 4 + padded, true);
  new DataView(header.buffer).setUint32(4, json.length, true);
  header.set(json, 8);
  const out = new Uint8Array(8 + header.length + offset);
  new DataView(out.buffer).setUint32(0, 4, true);
  new DataView(out.buffer).setUint32(4, header.length, true);
  out.set(header, 8);
  let at = 8 + header.length;
  for (const b of blobs) { out.set(b, at); at += b.length; }
  return out;
}

describe("the test-marked build's marker (scripts/test-build.ts)", () => {
  test("the define: `false` for a real build (no quotes, cmd.exe takes it), the label for a test build", () => {
    expect(testBuildDefineArg(false)).toBe("__MOSS_TEST_BUILD__=false");
    expect(testBuildDefineArg(true, "darwin")).toBe(`'__MOSS_TEST_BUILD__="${TEST_BUILD_LABEL}"'`);
    expect(testBuildDefineArg(true, "linux")).toBe(`'__MOSS_TEST_BUILD__="${TEST_BUILD_LABEL}"'`);
    // cmd.exe passes quotes on: the program's own argument rules make `\"` a quote inside a quoted argument.
    expect(testBuildDefineArg(true, "win32")).toBe(`"__MOSS_TEST_BUILD__=\\"${TEST_BUILD_LABEL}\\""`);
    expect(testBuildDefineArg(false, "win32")).toBe("__MOSS_TEST_BUILD__=false");
    expect(testBuildDefine(false)).toEqual({ __MOSS_TEST_BUILD__: "false" });
    expect(testBuildDefine(true)).toEqual({ __MOSS_TEST_BUILD__: JSON.stringify(TEST_BUILD_LABEL) });
    expect(TEST_BUILD_LABEL).toMatch(/^[A-Z-]+$/);
  });

  test("the gate: a real build carries neither the label nor the test-only code, a test build both", () => {
    const clean = utf8("moss 1.2.3 code");
    const both = utf8(`code ${TEST_BUILD_LABEL} and ${TEST_BUILD_SENTINEL}`);
    expect(testBuildMarkerProblems("core", clean, false)).toEqual([]);
    expect(testBuildMarkerProblems("core", both, true)).toEqual([]);
    expect(testBuildMarkerProblems("core", utf8(`x ${TEST_BUILD_LABEL}`), false)).toEqual([`core carries the test-build label ${TEST_BUILD_LABEL}: a real build never does`]);
    expect(testBuildMarkerProblems("core", utf8(`x ${TEST_BUILD_SENTINEL}`), false)[0]).toContain("compiled out");
    expect(testBuildMarkerProblems("core", clean, true)).toHaveLength(2);
    expect(testBuildMarkerProblems("core", utf8(TEST_BUILD_LABEL), true)[0]).toContain("test-only code");
    // The core's test-only reads (the acceptance's stop hold): a real core that still reads one fails.
    for (const t of TEST_ONLY_CORE_STRINGS) {
      expect(testBuildMarkerProblems("core", utf8(`x ${t} y`), false)).toEqual([`core reads ${t}: a real build's test-only path must be compiled out`]);
      expect(testBuildMarkerProblems("core", utf8(`${TEST_BUILD_LABEL} ${TEST_BUILD_SENTINEL} ${t}`), true)).toEqual([]);
    }
    expect(carriesTestBuild(clean)).toBe(false);
    expect(carriesTestBuild(utf8(TEST_BUILD_SENTINEL))).toBe(true);
  });

  test("an app.asar: its files read back; the label checked everywhere, the test-only code in what runs, not the maps", () => {
    const real = packAsar({ "package.json": "{}", "out/main/index.js": "real code", "out/main/index.js.map": `{"sourcesContent":["if (t) say('${TEST_BUILD_SENTINEL}')"]}` });
    const files = asarFiles(real);
    expect([...files.keys()].sort()).toEqual(["out/main/index.js", "out/main/index.js.map", "package.json"]);
    expect(new TextDecoder().decode(files.get("out/main/index.js")!)).toBe("real code");
    expect(asarMarkerProblems("app.asar", real, false)).toEqual([]);
    const leaked = packAsar({ "out/main/index.js": `say('${TEST_BUILD_SENTINEL}')` });
    expect(asarMarkerProblems("app.asar", leaked, false)[0]).toContain("compiled out");
    const labelled = packAsar({ "out/main/index.js.map": TEST_BUILD_LABEL });
    expect(asarMarkerProblems("app.asar", labelled, false)[0]).toContain("label");
    const test = packAsar({ "out/main/index.js": `log('${TEST_BUILD_LABEL}: a ${TEST_BUILD_SENTINEL}')` });
    expect(asarMarkerProblems("app.asar", test, true)).toEqual([]);
    expect(asarMarkerProblems("app.asar", real, true)).toHaveLength(2);
    // The test-only app paths: a real build's code reads neither variable, nor carries the acceptance build's label.
    for (const t of [...TEST_ONLY_APP_STRINGS, ...TEST_ONLY_MOSS_APP_STRINGS]) {
      // Each name is found.
      expect(asarMarkerProblems("app.asar", packAsar({ "out/main/index.js": `process.env.${t}` }), false)).toContain(`app.asar's code reads ${t}: a real build's test-only path must be compiled out`);
      expect(asarMarkerProblems("app.asar", packAsar({ "out/main/index.js.map": `process.env.${t}` }), false)).toEqual([]);
    }
    expect(asarMarkerProblems("app.asar", packAsar({ "out/main/index.js": ACCEPTANCE_BUILD_LABEL }), false)[0]).toContain("acceptance build");
    // A file kept outside the archive (app.asar.unpacked) isn't in it.
    expect([...asarFiles(packAsar({ "a.js": "x", "b.node": "y" }, ["b.node"])).keys()]).toEqual(["a.js"]);
    expect(() => asarFiles(utf8("not an archive at all"))).toThrow(/not an asar/);
  });

  test("the release define: the label in a release-shaped build's main process (and its first line), nowhere in a test twin's or an acceptance build's app.asar", () => {
    expect(releaseBuildDefine(true)).toEqual({ [RELEASE_BUILD_DEFINE_NAME]: JSON.stringify(RELEASE_BUILD_LABEL) });
    expect(releaseBuildDefine(false)).toEqual({ [RELEASE_BUILD_DEFINE_NAME]: "false" });
    expect(RELEASE_BUILD_BANNER).toContain(RELEASE_BUILD_LABEL);
    // Never mistaken for the test build's marker, by the marker gate or the release step's BUILD-COMMIT check.
    expect(carriesTestBuild(new TextEncoder().encode(RELEASE_BUILD_BANNER))).toBe(false);
    expect(/test build/i.test(RELEASE_BUILD_BANNER)).toBe(false);
    const release = packAsar({ "out/main/index.js": `${RELEASE_BUILD_BANNER}\nconsole.log(1)`, "package.json": "{}" });
    const plain = packAsar({ "out/main/index.js": "console.log(1)", "package.json": "{}" });
    expect(releaseMarkerProblems("app.asar", release, true)).toEqual([]);
    expect(releaseMarkerProblems("app.asar", plain, true)[0]).toContain("doesn't carry the release label");
    expect(releaseMarkerProblems("app.asar", plain, false)).toEqual([]);
    expect(releaseMarkerProblems("app.asar", release, false)[0]).toContain("a test twin or an acceptance build never does");
    expect(releaseMarkerProblems("app.asar", packAsar({ "package.json": "{}" }), true)[0]).toContain("no out/main/index.js");
    // A release's app.asar passes the test-build gate as a real build.
    expect(asarMarkerProblems("app.asar", release, false)).toEqual([]);
  });

  test("the live preview's define: the label only in its own build; a release's and the test twin's app.asar carry neither it nor a name only it reads", () => {
    expect(previewBuildDefine(true)).toEqual({ [PREVIEW_BUILD_DEFINE_NAME]: JSON.stringify(PREVIEW_BUILD_LABEL) });
    expect(previewBuildDefine(false)).toEqual({ [PREVIEW_BUILD_DEFINE_NAME]: "false" });
    expect(carriesTestBuild(utf8(PREVIEW_BUILD_LABEL))).toBe(false);
    const labelled = packAsar({ "out/main/index.js": `log('${PREVIEW_BUILD_LABEL}')` });
    for (const test of [false, true]) {
      // The test twin's own label and sentinel make it a passing test build; the preview's label in either is a problem.
      const base = test ? `${TEST_BUILD_LABEL} ${TEST_BUILD_SENTINEL} ` : "";
      expect(asarMarkerProblems("app.asar", packAsar({ "out/main/index.js": `${base}console.log(1)` }), test)).toEqual([]);
      expect(asarMarkerProblems("app.asar", packAsar({ "out/main/index.js": `${base}log('${PREVIEW_BUILD_LABEL}')` }), test)[0]).toContain("preview build's label");
      expect(asarMarkerProblems("app.asar", packAsar({ "out/main/index.js.map": `${base}${PREVIEW_BUILD_LABEL}` }), test).join(" ")).toContain("preview build's label");
      for (const t of PREVIEW_ONLY_APP_STRINGS) {
        expect(asarMarkerProblems("app.asar", packAsar({ "out/main/index.js": `${base}x ${t} y` }), test)).toContain(`app.asar's code reads ${t}: the preview's path must be compiled out of a real build and the test twin`);
        // The source map carries the source in every build: not a leak.
        expect(asarMarkerProblems("app.asar", packAsar({ "out/main/index.js": `${base}ok`, "out/main/index.js.map": `${t}` }), test)).toEqual([]);
      }
    }
    expect(labelled.length).toBeGreaterThan(0);
  });

  test("verify:sealed-core refuses a test-marked core before running it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lane-int-sealed-test-"));
    try {
      const core = join(dir, "moss-core");
      writeFileSync(core, `binary ${TEST_BUILD_LABEL} bytes`);
      expect(await verifySealedCore(core, { signed: true, sweep: false, requireProof: true })).toEqual([`ERROR: ${core} is a test-marked core (scripts/test-build.ts): never verified or shipped as a release's`]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
