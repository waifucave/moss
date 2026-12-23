import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PluginDownloads } from "../../packages/core/src/plugin-downloads/store";
import { placeEditors } from "./placed-editors";

test("an unreleased build put in a fresh home is ready there for the download its manifest names, and for no other", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "quiet-placed-")));
  try {
    const [from, home] = [join(root, "from"), join(root, "home")];
    const d = { url: "https://example.com/deckcraft.zip", sha256: "a".repeat(64), size: 3, unpack: "zip" as const, title: "Slides" };
    mkdirSync(join(from, "office", "deckcraft", "assets"), { recursive: true });
    writeFileSync(join(from, "office", "deckcraft", "assets", "a.js"), "abc");
    writeFileSync(join(from, "office", "deckcraft.json"), JSON.stringify(d));
    expect(placeEditors(from, home)).toEqual(["deckcraft"]);
    const store = new PluginDownloads({ home });
    expect(store.status("office", "deckcraft", d).state).toBe("ready");
    expect(store.status("office", "deckcraft", { ...d, sha256: "b".repeat(64) }).state).toBe("absent");
    expect(store.status("office", "wordcraft", d).state).toBe("absent");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a run without such builds places nothing", () => {
  expect(placeEditors(undefined, "/nowhere")).toEqual([]);
  expect(placeEditors("", "/nowhere")).toEqual([]);
});
