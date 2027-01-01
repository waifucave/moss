import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mergedProgramOkLines } from "../../packages/plugin-sdk/src/manifest/validate";
import { previewFamilies, previewPhone, previewTablet, COPY_ID, PREVIEW_DEVICE_STEPS, buildCopy, cardLinesOf, cardProblems, expectedCard, layoutProblems, listFolder, PANEL_STATE, onRunner, readManifest, readStamp, showEntries, treeText } from "./preview-device-step";

describe("the preview-device unit's checks", () => {
  test("the hosted unit uses an existing phone first, otherwise the selected Xcode runtime", () => {
    const phone = { name: "iPhone 17e", udid: "6A8E3D1B-0C2F-4B7A-9E55-1D2C3B4A5F60", state: "Shutdown" };
    const other = { ...phone, udid: "7B1C2D3E-4F50-4A61-8B72-93A4B5C6D7E8" };
    const all = { "com.apple.CoreSimulator.SimRuntime.iOS-26-4": [other], "com.apple.CoreSimulator.SimRuntime.iOS-26-5": [phone] };
    expect(previewPhone(all)).toEqual(phone);
    other.state = "Booted";
    expect(previewPhone(all)).toEqual(other);
    expect(previewPhone({})).toBeUndefined();
  });

  test("two rows, named for the unit", () => {
    expect(PREVIEW_DEVICE_STEPS).toHaveLength(2);
    for (const s of PREVIEW_DEVICE_STEPS) expect(s).toStartWith("preview-device: ");
  });

  test("a job of its own checks the device it names, and one that names none checks both", () => {
    expect([previewFamilies("iPad"), previewFamilies("iPhone"), previewFamilies("")]).toEqual([["iPad"], ["iPhone"], ["iPad", "iPhone"]]);
    expect(() => previewFamilies("iPod")).toThrow("not iPad or iPhone");
  });

  test("the tablet must be stopped on the same runtime as the phone", () => {
    const phone = { name: "iPhone 17e", udid: "6A8E3D1B-0C2F-4B7A-9E55-1D2C3B4A5F60", state: "Shutdown" };
    const pad = { name: "iPad Pro", udid: "7B1C2D3E-4F50-4A61-8B72-93A4B5C6D7E8", state: "Shutdown" };
    expect(previewTablet({ older: [pad], current: [phone] }, phone.udid)).toBeUndefined();
    expect(previewTablet({ current: [phone, pad] }, phone.udid)).toEqual(pad);
    pad.state = "Booted";
    expect(previewTablet({ current: [phone, pad] }, phone.udid)).toBeUndefined();
  });

  test("it runs on a GitHub-hosted runner and nowhere else", () => {
    expect(onRunner({ GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted" })).toBe(true);
    expect(onRunner({ GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "self-hosted" })).toBe(false);
    expect(onRunner({ GITHUB_ACTIONS: "true" })).toBe(false);
    expect(onRunner({})).toBe(false);
  });

  test("the card's expected lines come from the manifest, and match what the SDK writes for it", () => {
    const m = readManifest();
    const want = expectedCard(m);
    expect(want.programs).toHaveLength(3);
    expect(want.programs.join(" ")).toContain(": xcrun.");
    expect(want.programs.join(" ")).toContain(": plutil.");
    expect(want.programs.join(" ")).toContain(": sips.");
    const merged = mergedProgramOkLines({ outside: { programs: m.host.outside.programs, read: [], spawns: m.host.outside.spawns, servers: [] }, manifest: m as never }, "darwin-arm64");
    expect(merged.lines).toEqual([want.tool]);
    expect(want.tool).toContain('"baguette 0.5.9 (iOS Simulator streaming and touch)" (about 46 MB) from github.com');
    expect(want.tool).toContain('runs Baguette from it outside MOSS\'s sandbox');
    expect(want.tool).toContain('as its process "stream"');
    expect(want.tool).toContain('as its process "input"');
  });

  test("a card with the three parts has no problem; each missing or doubled part is named", () => {
    const want = expectedCard(readManifest());
    const ok = ["Device preview", ...want.programs, want.tool, "An iOS Simulator beside a coding session; it uses baguette, an open-source tool."];
    expect(cardProblems(ok, want)).toEqual([]);
    expect(cardProblems(ok.filter((l) => !l.includes(": plutil.")), want).join(" ")).toContain("programs line is missing");
    const differs = ok.map((l) => (l === want.tool ? l.replace("about 46 MB", "about 99 MB") : l));
    expect(cardProblems(differs, want).join(" ")).toContain("expected");
    const twice = [...ok, 'It downloads "baguette 0.5.9 (iOS Simulator streaming and touch)" (about 46 MB) from github.com when it first needs it, checked against the hash in its manifest.'];
    expect(cardProblems(twice, want).join(" ")).toContain("named in 2 lines, not one");
  });

  test("the panel's state is read by a script that parses and says needs-tool, ready or loading", () => {
    expect(() => new Function(`return ${PANEL_STATE}`)).not.toThrow();
    const doc = (html: { button: boolean; bar: boolean }) => ({
      querySelectorAll: () => [],
      querySelector: (sel: string) => (sel === ".pv__bar" && html.bar ? {} : sel === '[data-preview="status"] button.pv__button' && html.button ? {} : sel === '[data-preview="status"]' ? { innerText: "note  text" } : null),
    });
    const read = (html: { button: boolean; bar: boolean }) => JSON.parse(new Function("document", `return ${PANEL_STATE}`)(doc(html))) as { state: string; note: string };
    expect(read({ button: true, bar: false }).state).toBe("needs-tool");
    expect(read({ button: false, bar: true }).state).toBe("ready");
    expect(read({ button: false, bar: false })).toMatchObject({ state: "loading", note: "note text" });
  });

  test("a card's strings are read one line each, nested or not", () => {
    expect(cardLinesOf({ title: "T", list: ["a", { x: "b\n c " }], n: 3 })).toEqual(["T", "a", "b", "c"]);
  });

  test("the unpacked folder is judged: the program there and executable, or what was found", () => {
    const dir = mkdtempSync(join(tmpdir(), "preview-device-test-"));
    try {
      const files = join(dir, "files");
      mkdirSync(join(files, "lib"), { recursive: true });
      writeFileSync(join(files, "lib", "x.dylib"), "x");
      expect(layoutProblems(files, "Baguette").join(" ")).toContain("not in the unpacked folder");
      expect(layoutProblems(files, "Baguette").join(" ")).toContain("lib/");
      writeFileSync(join(files, "Baguette"), "#!/bin/sh\n");
      chmodSync(join(files, "Baguette"), 0o644);
      expect(layoutProblems(files, "Baguette").join(" ")).toContain("not executable");
      chmodSync(join(files, "Baguette"), 0o755);
      expect(layoutProblems(files, "Baguette")).toEqual([]);
      expect(showEntries(listFolder(files))).toBe("Baguette=10 x, lib/=dir");
      expect(treeText(files)).toContain("lib/ | ");
      expect(treeText(join(dir, "none"))).toContain("no folder");
      writeFileSync(join(dir, ".moss-download.json"), JSON.stringify({ sha256: "ab", size: 5, root: "r", files: [1, 2] }));
      expect(readStamp(dir)).toEqual({ sha256: "ab", size: 5, root: "r", files: 2 });
      expect(readStamp(join(dir, "none")).why).toContain("no stamp");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the copy is the plugin built as the release builds it, under another id, with modules for its entries", async () => {
    const dir = mkdtempSync(join(tmpdir(), "preview-device-copy-"));
    try {
      const at = await buildCopy(dir);
      expect(JSON.parse(readFileSync(join(at, "moss.json"), "utf8")).id).toBe(COPY_ID);
      const m = JSON.parse(readFileSync(join(at, "moss.json"), "utf8")) as { host: { entry: string }; client: { entry: string }; built?: boolean };
      expect(m.host.entry).toEndWith(".js");
      expect(m.client.entry).toEndWith(".js");
      expect(m.built).toBeUndefined();
      expect(existsSync(join(at, m.host.entry))).toBe(true);
      expect(existsSync(join(at, m.client.entry))).toBe(true);
      expect(existsSync(join(at, "node_modules"))).toBe(false);
      expect(existsSync(join(at, "test"))).toBe(false);
      // its strings and the keys its client asks for carry the copy's id, so the window finds them
      const keys = Object.keys((JSON.parse(readFileSync(join(at, "locales", "en.json"), "utf8")) as { strings: Record<string, string> }).strings);
      expect(keys.length).toBeGreaterThan(5);
      for (const k of keys) expect(k.startsWith(`${COPY_ID}.`)).toBe(true);
      expect(readFileSync(join(at, m.client.entry), "utf8")).toContain(`"${COPY_ID}.getTool"`);
      // the client carries the SDK's screen viewer inside it: nothing is left to resolve
      expect(readFileSync(join(at, m.client.entry), "utf8")).not.toContain("@waifucave/moss-plugin-sdk/screen-viewer");
      expect(existsSync(join(at, "locales", "en.json"))).toBe(true);
      expect(existsSync(join(at, "assets", "icon.svg"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
