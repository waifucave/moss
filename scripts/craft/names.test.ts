// The names-out check (scripts/craft/names.ts): a forbidden name is found in text and in binary files, and the licence
// and notice files may name their authors.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nameHits } from "./names";

const tmp = mkdtempSync(join(tmpdir(), "craft-names-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

test("a clean build passes; a name in a wasm's bytes, a Discord link and an update endpoint are each found; notices are left out", () => {
  const clean = join(tmp, "clean");
  mkdirSync(join(clean, "snippets"), { recursive: true });
  writeFileSync(join(clean, "index.html"), "<title>Sheets</title>");
  writeFileSync(join(clean, "NOTICE"), "GridCraft by the ArtCraft team");
  writeFileSync(join(clean, "MOSS-NOTICE.txt"), "Based on GridCraft by the ArtCraft team");
  writeFileSync(join(clean, "LICENSE-APACHE"), "ArtCraft");
  expect(nameHits([clean])).toEqual([]);

  const dirty = join(tmp, "dirty");
  mkdirSync(join(dirty, "snippets"), { recursive: true });
  writeFileSync(join(dirty, "app_bg.wasm"), new Uint8Array([0, 1, ...Buffer.from("About ArtCraft"), 0, 255]));
  writeFileSync(join(dirty, "snippets", "help.js"), "open('https://discord.gg/x'); fetch('https://github.com/a/b/releases/latest'); 'getartcraft.com'");
  const hits = nameHits([dirty]);
  expect(hits.map((h) => h.name).sort()).toEqual(["ArtCraft", "Discord", "an update check's endpoint", "getartcraft"]);
  expect(hits.find((h) => h.name === "ArtCraft")?.context).toBe("..About ArtCraft..");
});

test("a batch-2 editor's own display name is found in its own build folder, and only there", () => {
  const dir = join(tmp, "craft-lightcraft-web");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "app_bg.wasm"), new Uint8Array([0, ...Buffer.from("Welcome to LightCraft"), 0]));
  expect(nameHits([dir]).map((h) => h.name)).toEqual(["LightCraft"]);
  const other = join(tmp, "elsewhere");
  mkdirSync(other, { recursive: true });
  writeFileSync(join(other, "app_bg.wasm"), new Uint8Array([0, ...Buffer.from("Welcome to LightCraft"), 0]));
  expect(nameHits([other])).toEqual([]);
});

test("a name in a Windows program's UTF-16 text (its version details) is found, at an even or an odd place", () => {
  const dir = join(tmp, "windows");
  mkdirSync(dir, { recursive: true });
  for (const pad of [2, 3]) {
    writeFileSync(join(dir, "photocraft-cli.exe"), Buffer.concat([Buffer.alloc(pad, 7), Buffer.from("by ArtCraft", "utf16le")]));
    expect(nameHits([dir]).map((h) => [h.name, h.offset]), String(pad)).toEqual([["ArtCraft", pad + 6]]);
  }
});
