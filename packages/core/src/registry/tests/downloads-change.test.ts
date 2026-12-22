// A plugin's `downloads` and the OK (§5.6): adding a download, or changing any field of one, asks again, for a folder
// change and for an update from an index alike; a manifest without downloads reads as before.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PLUGIN_API_VERSION, treeHash, validateTree } from "@waifucave/moss-plugin-sdk";
import { classifyChange, okSnapshot, updateAddsTrigger } from "../changes";
import { treeOkLines } from "../folders";
import { folderReader, treeEntries } from "../tree";
import { validatePluginFolder } from "../validate";

const SHA = "b".repeat(64);
const editor = { url: "https://github.com/acme/editor/releases/download/v1/editor.zip", sha256: SHA, size: 14_000_000, unpack: "zip", title: "the editor" };
const manifest = (downloads?: Record<string, unknown>) =>
  JSON.stringify({ manifest: 1, id: "office", name: "Office", version: "1.0.0", engines: { moss: `^${PLUGIN_API_VERSION}` }, ...(downloads ? { downloads } : {}) });

async function snap(downloads?: Record<string, unknown>) {
  const root = join(mkdtempSync(join(tmpdir(), "moss-downloads-change-")), "office");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "moss.json"), manifest(downloads));
  writeFileSync(join(root, "README.md"), "hi");
  const entries = treeEntries(root);
  const tree = await validateTree(folderReader(root), { folderName: "office" });
  expect([tree.ok, tree.top.issues.filter((i) => i.severity === "error")]).toEqual([true, []]);
  return { ...okSnapshot(await treeHash(entries), entries, tree, () => []), okLines: treeOkLines(root, tree) };
}

describe("downloads and the OK", () => {
  test("adding a download, or changing any field of one, asks again; the same one applies", async () => {
    const none = await snap();
    const one = await snap({ editor });
    expect(classifyChange(none, one)).toBe("asks-again");
    expect(classifyChange(one, await snap({ editor }))).toBe("applies");
    for (const [field, value] of [["sha256", "c".repeat(64)], ["size", 14_000_001], ["url", "https://github.com/acme/editor/releases/download/v2/editor.zip"], ["unpack", "tar.gz"], ["root", "dist"], ["title", "an editor"]] as const) {
      const changed = await snap({ editor: { ...editor, [field]: value } });
      expect([field, classifyChange(one, changed)]).toEqual([field, "asks-again"]);
      // An update from an index is held to the same: its OK doesn't cover a changed download.
      expect([field, updateAddsTrigger(one, changed)]).toEqual([field, "it adds or changes a download"]);
    }
    expect(updateAddsTrigger(none, one)).toBe("it adds or changes a download");
    expect(updateAddsTrigger(one, await snap({ editor }))).toBeUndefined();
  });

  test("its OK card names the download; a plugin without downloads keeps the snapshot it had", async () => {
    const one = await snap({ editor });
    expect(one.okLines).toContain('It downloads "the editor" (about 14 MB) from github.com when it first needs it, checked against the hash in its manifest.');
    const none = await snap();
    expect(JSON.parse(none.plugins[""]!.runs)).not.toHaveProperty("downloads");
  });
});

describe("the OK text for another environment", () => {
  test("a check for another OS names that OS's downloads and the shared ones, never this environment's own", async () => {
    const root = join(mkdtempSync(join(tmpdir(), "moss-downloads-os-")), "office");
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, "moss.json"), manifest({ mac: { ...editor, title: "the Mac build", platform: "darwin-arm64" }, win: { ...editor, title: "the Windows build", platform: "windows-x64" }, all: { ...editor, title: "the shared part" } }));
    const titles = async (os: "macos" | "windows" | "linux") => (await validatePluginFolder(root, { os })).okText.map((l) => /^It downloads "([^"]+)"/.exec(l)?.[1]).filter((t) => t !== undefined);
    const win = await titles("windows");
    const linux = await titles("linux");
    console.log(`evidence: the OK text written for windows names ${JSON.stringify(win)}; for linux ${JSON.stringify(linux)}`);
    expect(win).toEqual(["the Windows build", "the shared part"]);
    expect(linux).toEqual(["the shared part"]);
  });
});
