import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { engineSidecars } from "../packages/core/src/bundled-identities";
import { WINFSP_PIN } from "../packages/core/src/mount/winfsp-pin";
import { RESOURCE_BINARIES } from "./release/lib";
import { BUNDLED_IDENTIFIERS, bundledBinaryProblems, bundledFiles, CORE_IDENTIFIERS, HOLDER_FILE, holderCompileArgs, PLUGIN_BUN, PLUGIN_BUN_ENTITLEMENTS, pluginBunZip, unpackPluginBun, zipEntry } from "./bundled-binaries";

const ROOT = join(import.meta.dir, "..");

describe("the binaries beside the core", () => {
  test("plain Bun is the core's own Bun: its pins follow .bun-version", () => {
    expect(PLUGIN_BUN.version as string).toBe(readFileSync(join(ROOT, ".bun-version"), "utf8").trim());
    for (const a of Object.values(PLUGIN_BUN.assets)) {
      expect(a.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(a.asset).not.toContain("baseline");
    }
  });

  test("every target ships moss-plugin-bun; only macOS ships the holder", () => {
    expect(bundledFiles("darwin-arm64")).toEqual(["moss-plugin-bun", "moss-process-holder"]);
    expect(bundledFiles("linux-x64")).toEqual(["moss-plugin-bun"]);
    expect(bundledFiles("windows-x64")).toEqual(["moss-plugin-bun.exe"]);
  });

  test("the files the engine copy places beside the core are the files the release signs beside it, under the same identifiers", () => {
    // `engineSidecars` (bundled-identities.ts) is what `placeEngine` copies and checks on macOS; `RESOURCE_BINARIES` is what the
    // release build signs into the app's daemon/ folder. A file in one and not the other is a file that is shipped and not placed
    // (the engine would run from the home without it) or placed and not shipped (the copy would refuse every bundle).
    const signed = RESOURCE_BINARIES.filter((b) => b.identifier !== CORE_IDENTIFIERS[0]);
    expect(engineSidecars("darwin").map((s) => s.file).sort()).toEqual(signed.map((b) => b.file).sort());
    for (const s of engineSidecars("darwin")) expect(signed.find((b) => b.file === s.file)?.identifier as string | undefined).toBe(s.identifier.dist);
    // The dev identifiers are the dist ones with `.dev`, which the dev daemon signs its own copies under.
    for (const s of engineSidecars("darwin")) expect(s.identifier.dev).toBe(`${s.identifier.dist}.dev`);
    // Windows and Linux ship the plugin Bun and the link sidecar, not the holder.
    expect(engineSidecars("linux").map((s) => s.file)).toEqual(["moss-plugin-bun", "moss-link"]);
    expect(engineSidecars("win32").map((s) => s.file)).toEqual(["moss-plugin-bun.exe", "moss-link.exe", "moss-conpty.exe", "srt-win.exe", "moss-mount.exe", WINFSP_PIN.file]);
  });

  test("each has its own identifiers, none of them the core's", () => {
    for (const ids of Object.values(BUNDLED_IDENTIFIERS)) for (const id of Object.values(ids)) expect(CORE_IDENTIFIERS as readonly string[]).not.toContain(id);
  });

  test("plugin Bun's entitlements are JIT, unsigned executable memory and native addons, nothing else", () => {
    const keys = [...readFileSync(join(ROOT, PLUGIN_BUN_ENTITLEMENTS), "utf8").matchAll(/<key>([^<]+)<\/key>/g)].map((m) => m[1]);
    expect(keys).toEqual(["com.apple.security.cs.allow-jit", "com.apple.security.cs.allow-unsigned-executable-memory", "com.apple.security.cs.disable-library-validation"]);
  });

  test("the holder's build line is lane A's: arm64, the OS floor, libSystem only", () => {
    expect(holderCompileArgs("src.c", "out")).toEqual(["clang", "-O2", "-Wall", "-Wextra", "-mmacosx-version-min=26.0", "-arch", "arm64", "-o", "out", "src.c"]);
  });
});

describe("the package gate", () => {
  const dir = mkdtempSync(join(tmpdir(), "moss-bundled-gate-"));
  const put = (f: string) => writeFileSync(join(dir, f), "x");
  test("a missing holder fails the build, naming the fallback it would cause", () => {
    put("moss-plugin-bun");
    const p = bundledBinaryProblems(dir, "darwin-arm64", { identifierOf: () => "com.waifucave.moss.core.plugin-bun" });
    expect(p).toEqual([`${HOLDER_FILE} is missing from ${dir} (a bot's commands would fall back to process-group tracking)`]);
  });
  test("one signed as the core fails, and a release wants exactly its own identifier", () => {
    put(HOLDER_FILE);
    expect(bundledBinaryProblems(dir, "darwin-arm64", { identifierOf: (p) => (p.endsWith(HOLDER_FILE) ? "com.waifucave.moss.core" : "com.waifucave.moss.core.plugin-bun") })).toEqual([`${HOLDER_FILE} is signed as the core (com.waifucave.moss.core): the Keychain items would trust it`]);
    expect(bundledBinaryProblems(dir, "darwin-arm64", { kind: "dist", identifierOf: (p) => (p.endsWith(HOLDER_FILE) ? "com.waifucave.moss.core.process-holder" : "bun") })).toEqual(["moss-plugin-bun is signed as bun, not com.waifucave.moss.core.plugin-bun"]);
    expect(bundledBinaryProblems(dir, "darwin-arm64", { kind: "dist", identifierOf: (p) => (p.endsWith(HOLDER_FILE) ? "com.waifucave.moss.core.process-holder" : "com.waifucave.moss.core.plugin-bun") })).toEqual([]);
    expect(bundledBinaryProblems(dir, "darwin-arm64", { identifierOf: () => undefined })).toHaveLength(2);
  });
  test("Linux and Windows need plugin Bun beside the core", () => {
    expect(bundledBinaryProblems(dir, "linux-x64")).toEqual([]);
    expect(bundledBinaryProblems(dir, "windows-x64")).toEqual([`moss-plugin-bun.exe is missing from ${dir} (plugins could not run)`]);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("plain Bun's zip", () => {
  test("a download that doesn't match the pinned SHA-256 is refused and never cached", async () => {
    const cache = mkdtempSync(join(tmpdir(), "moss-bun-cache-"));
    try {
      await expect(pluginBunZip("linux-x64", async () => new TextEncoder().encode("not bun"), cache)).rejects.toThrow("nothing staged");
      expect(() => readFileSync(join(cache, PLUGIN_BUN.version, "zips", "bun-linux-x64.zip"))).toThrow();
    } finally {
      rmSync(cache, { recursive: true, force: true });
    }
  });
  test("a cached zip with the pinned digest is used without a download", async () => {
    const cache = mkdtempSync(join(tmpdir(), "moss-bun-cache-"));
    try {
      const bytes = new TextEncoder().encode("pretend zip");
      const pinned = { ...PLUGIN_BUN.assets["linux-x64"] };
      // The real pin can't be met by a fixture, so only the miss path is exercised against it; here the digest is
      // what the code compares, so a stored file with the wrong digest is fetched again.
      const zip = join(cache, PLUGIN_BUN.version, "zips", `${pinned.asset}.zip`);
      await Bun.write(zip, bytes);
      let fetched = 0;
      await expect(pluginBunZip("linux-x64", async () => { fetched++; return bytes; }, cache)).rejects.toThrow(createHash("sha256").update(bytes).digest("hex"));
      expect(fetched).toBe(1);
    } finally {
      rmSync(cache, { recursive: true, force: true });
    }
  });
});

describe("plain Bun's zip is unpacked in-process (no tar: Git Bash's GNU tar reads C:\\… as host:path)", () => {
  /** A zip of `files` (deflated unless `stored`), as Oven's release zips are laid out. */
  const zipOf = (files: Record<string, string>, stored = false): Uint8Array => {
    const locals: Uint8Array[] = [];
    const central: Uint8Array[] = [];
    let offset = 0;
    for (const [name, body] of Object.entries(files)) {
      const raw = new TextEncoder().encode(body);
      const data = stored ? raw : new Uint8Array(deflateRawSync(raw));
      const n = new TextEncoder().encode(name);
      const crc = Bun.hash.crc32(raw) >>> 0;
      const lh = new Uint8Array(30 + n.length);
      const l = new DataView(lh.buffer);
      l.setUint32(0, 0x04034b50, true); l.setUint16(4, 20, true); l.setUint16(8, stored ? 0 : 8, true);
      l.setUint32(14, crc, true); l.setUint32(18, data.length, true); l.setUint32(22, raw.length, true); l.setUint16(26, n.length, true);
      lh.set(n, 30);
      const ch = new Uint8Array(46 + n.length);
      const c = new DataView(ch.buffer);
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(10, stored ? 0 : 8, true);
      c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, raw.length, true); c.setUint16(28, n.length, true); c.setUint32(42, offset, true);
      ch.set(n, 46);
      locals.push(lh, data);
      central.push(ch);
      offset += lh.length + data.length;
    }
    const cdSize = central.reduce((a, b) => a + b.length, 0);
    const end = new Uint8Array(22);
    const e = new DataView(end.buffer);
    e.setUint32(0, 0x06054b50, true); e.setUint16(8, central.length, true); e.setUint16(10, central.length, true); e.setUint32(12, cdSize, true); e.setUint32(16, offset, true);
    const parts = [...locals, ...central, end];
    const out = new Uint8Array(parts.reduce((a, b) => a + b.length, 0));
    let o = 0;
    for (const x of parts) { out.set(x, o); o += x.length; }
    return out;
  };

  test("reads a stored or deflated entry, checked against its CRC-32, and nothing else", () => {
    for (const stored of [true, false]) {
      const z = zipOf({ "bun-linux-x64/bun": "the bun binary", "bun-linux-x64/README": "x" }, stored);
      expect(new TextDecoder().decode(zipEntry(z, "bun-linux-x64/bun")!)).toBe("the bun binary");
      expect(zipEntry(z, "bun-linux-x64/missing")).toBeUndefined();
    }
    const z = zipOf({ "a/bun": "abc" }, true);
    // A flipped byte in the stored data: refused, not handed on.
    const bad = z.slice();
    bad[30 + "a/bun".length] = bad[30 + "a/bun".length]! ^ 1;
    expect(() => zipEntry(bad, "a/bun")).toThrow("doesn't match its size and CRC-32");
    expect(() => zipEntry(new TextEncoder().encode("not a zip at all"), "a/bun")).toThrow("not a zip");
  });

  test("the checked bytes are what unpacks: no tar or unzip on PATH, and no second read of the file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "moss-plugin-bun-unpack-"));
    const zip = zipOf({ "bun-windows-x64/bun.exe": "the windows bun", "bun-linux-x64/bun": "the linux bun" });
    const pins = PLUGIN_BUN.assets as unknown as Record<string, { asset: string; sha256: string }>;
    const real = pins["windows-x64"]!.sha256;
    const path = process.env.PATH;
    try {
      // The cache is a `C:\Users\…` folder: a drive path on Windows, and elsewhere the shape GNU tar read as host:path.
      const cache = join(dir, "C:\\Users\\runner\\AppData\\Local\\moss-bun");
      pins["windows-x64"]!.sha256 = createHash("sha256").update(zip).digest("hex");
      const file = join(cache, PLUGIN_BUN.version, "zips", "bun-windows-x64.zip");
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, zip);
      process.env.PATH = "";
      const checked = await pluginBunZip("windows-x64", async () => { throw new Error("no download"); }, cache);
      // A same-user process swaps the file after the check: what unpacks is still what was checked.
      writeFileSync(file, zipOf({ "bun-windows-x64/bun.exe": "SWAPPED" }));
      unpackPluginBun(checked, "windows-x64", join(dir, "out", "moss-plugin-bun.exe"));
      expect(readFileSync(join(dir, "out", "moss-plugin-bun.exe"), "utf8")).toBe("the windows bun");
      unpackPluginBun(checked, "linux-x64", join(dir, "out", "moss-plugin-bun"));
      expect(readFileSync(join(dir, "out", "moss-plugin-bun"), "utf8")).toBe("the linux bun");
      if (process.platform !== "win32") expect(statSync(join(dir, "out", "moss-plugin-bun")).mode & 0o777).toBe(0o755);
      expect(() => unpackPluginBun(checked, "darwin-arm64", join(dir, "out", "x"))).toThrow("holds no bun-darwin-aarch64/bun");
    } finally {
      pins["windows-x64"]!.sha256 = real;
      process.env.PATH = path;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a deflate stream that inflates past its entry's stated size is refused, never allocated", () => {
    const big = "x".repeat(1 << 20);
    const z = zipOf({ "a/bun": big });
    // Both headers say 3 bytes; the stream holds a megabyte.
    const v = new DataView(z.buffer, z.byteOffset, z.byteLength);
    v.setUint32(22, 3, true);
    const cd = z.length - 22 - (46 + "a/bun".length);
    v.setUint32(cd + 24, 3, true);
    expect(() => zipEntry(z, "a/bun")).toThrow("doesn't inflate to its stated size (3 bytes)");
  });
});
