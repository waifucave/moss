// An app bundle's version from a binary Info.plist, read in the engine's own process (plist.ts) instead of through `plutil`.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { darwinTest } from "../../../test/helpers/darwin-only";
import { binaryPlistString } from "../plist";
import { bundleRelease } from "../world";

/** A `bplist00` of one dictionary of strings (ASCII, or UTF-16 for a string with a character past 0x7f), with 1-byte
 *  refs and 2-byte offsets; `long` writes every count through the 0xF + int form. */
function bplist(entries: readonly [string, string][], o: { long?: boolean } = {}): Uint8Array {
  const objects: Uint8Array[] = [];
  const count = (type: number, n: number): number[] => (n < 15 && o.long !== true ? [(type << 4) | n] : [(type << 4) | 0xf, 0x11, n >> 8, n & 0xff]);
  const str = (s: string): Uint8Array => {
    if ([...s].every((c) => c.charCodeAt(0) < 0x80)) return new Uint8Array([...count(0x5, s.length), ...Buffer.from(s, "latin1")]);
    const units: number[] = [];
    for (let i = 0; i < s.length; i++) units.push(s.charCodeAt(i) >> 8, s.charCodeAt(i) & 0xff);
    return new Uint8Array([...count(0x6, s.length), ...units]);
  };
  const n = entries.length;
  // Object 0 is the dictionary; keys are 1..n, values n+1..2n.
  objects.push(new Uint8Array([...count(0xd, n), ...entries.map((_, i) => 1 + i), ...entries.map((_, i) => 1 + n + i)]));
  for (const [k] of entries) objects.push(str(k));
  for (const [, v] of entries) objects.push(str(v));
  const parts: number[] = [...Buffer.from("bplist00", "latin1")];
  const offsets: number[] = [];
  for (const obj of objects) { offsets.push(parts.length); parts.push(...obj); }
  const tableAt = parts.length;
  for (const off of offsets) parts.push(off >> 8, off & 0xff);
  const be8 = (v: number) => [0, 0, 0, 0, (v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
  parts.push(0, 0, 0, 0, 0, 0, 2, 1, ...be8(objects.length), ...be8(0), ...be8(tableAt));
  return new Uint8Array(parts);
}

describe("a binary Info.plist's version, read without a child process", () => {
  test("the string under a key of the top dictionary; another key, a missing key, a short or foreign file: undefined", () => {
    const p = bplist([["CFBundleName", "MOSS"], ["CFBundleShortVersionString", "1.111.1"], ["CFBundleIdentifier", "com.example.x"]]);
    expect(binaryPlistString(p, "CFBundleShortVersionString")).toBe("1.111.1");
    expect(binaryPlistString(p, "CFBundleName")).toBe("MOSS");
    expect(binaryPlistString(p, "Nope")).toBeUndefined();
    expect(binaryPlistString(p.subarray(0, 20), "CFBundleShortVersionString")).toBeUndefined();
    expect(binaryPlistString(Buffer.from("<?xml version=\"1.0\"?><plist/>"), "CFBundleShortVersionString")).toBeUndefined();
  });

  test("long counts and UTF-16 strings", () => {
    const long = "1.2.3-" + "x".repeat(40);
    expect(binaryPlistString(bplist([["CFBundleShortVersionString", long]], { long: true }), "CFBundleShortVersionString")).toBe(long);
    expect(binaryPlistString(bplist([["CFBundleShortVersionString", "2.0 β"]]), "CFBundleShortVersionString")).toBe("2.0 β");
  });

  test("a file whose offsets or counts point past its end is undefined, never a throw", () => {
    const p = bplist([["CFBundleShortVersionString", "1.0"]]);
    const cut = new Uint8Array(p);
    cut[cut.length - 1] = 0xff; // the offset table's place, past the end
    expect(binaryPlistString(cut, "CFBundleShortVersionString")).toBeUndefined();
    const many = new Uint8Array(p);
    many[8] = 0xdf; // the dictionary claims a long count with no int after it
    expect(binaryPlistString(many, "CFBundleShortVersionString")).toBeUndefined();
  });

  test("bundleRelease reads a binary Info.plist itself", () => {
    expect(bundleRelease("/A/MOSS.app", () => Buffer.from(bplist([["CFBundleShortVersionString", "1.111.1"]])))).toBe("1.111.1");
  });

  // What Apple's own tool writes: an XML plist converted with `plutil -convert binary1` (this test's child process, never the engine's).
  darwinTest("a plist plutil wrote in binary form reads the same as its XML", () => {
    const dir = mkdtempSync(join(tmpdir(), "moss-bplist-"));
    try {
      const file = join(dir, "Info.plist");
      writeFileSync(file, `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>CFBundleName</key><string>MOSS</string><key>CFBundleShortVersionString</key><string>1.111.1</string><key>LSMinimumSystemVersion</key><string>26.0</string><key>NSHighResolutionCapable</key><true/><key>CFBundleVersion</key><integer>42</integer></dict></plist>\n`);
      expect(spawnSync("plutil", ["-convert", "binary1", file]).status).toBe(0);
      const bytes = readFileSync(file);
      expect(bytes.subarray(0, 8).toString("latin1")).toBe("bplist00");
      expect(binaryPlistString(bytes, "CFBundleShortVersionString")).toBe("1.111.1");
      expect(binaryPlistString(bytes, "CFBundleVersion")).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
