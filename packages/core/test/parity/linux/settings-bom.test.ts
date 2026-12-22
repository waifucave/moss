// Settings a person edits by hand: a file with a leading UTF-8 byte-order mark (what Windows PowerShell 5's
// `Set-Content -Encoding UTF8` and Notepad's "UTF-8 with BOM" write) loads like one without. Runs on every OS.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadSettings } from "../../../src/settings";

const dir = mkdtempSync(join(tmpdir(), "moss-parity-bom-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("a settings file with a UTF-8 byte-order mark", () => {
  test("loads the same as the file without it", () => {
    const plain = join(dir, "plain.json");
    const bom = join(dir, "bom.json");
    const body = `${JSON.stringify({ schemaVersion: 3 }, null, 2)}\n`;
    writeFileSync(plain, body);
    writeFileSync(bom, `﻿${body}`);
    expect(readFileSync(bom, "utf8").charCodeAt(0)).toBe(0xfeff);
    const a = loadSettings(plain);
    const b = loadSettings(bom);
    expect(b).toEqual(a);
    console.log(`parity: settings with a BOM loaded = ${JSON.stringify(b) === JSON.stringify(a)} (schemaVersion ${b.schemaVersion})`);
  });
});
