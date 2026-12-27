import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { engineSidecars, SCREEN_APP_FILE, SCREEN_IDENTIFIER } from "../packages/core/src/bundled-identities";
import { guideBinary, SCREEN_APP_NAME } from "../packages/core/src/screen/binary";
import { WINFSP_PIN } from "../packages/core/src/mount/winfsp-pin";
import { RESOURCE_BINARIES } from "./release/lib";
import {
  BUNDLED_IDENTIFIERS, buildScreenApp, bundledBinaryProblems, bundledFiles, bundledFolders, chmodStaged, CORE_IDENTIFIERS, HOLDER_FILE, holderCompileArgs, layOutScreenApp, PLUGIN_BUN, PLUGIN_BUN_ENTITLEMENTS,
  findSwift, GUIDE_FILE, guideAdhocSignArgs, guideDevSignArgs, holdsPath, pluginBunZip, requiredScreenProblem, screenAdhocSignArgs, screenAppNames, screenBinPathArgs, screenBuildArgs, screenPartArgs, screenDevSignArgs, SCREEN_ICON, screenInfoPlist, stageBuilt, unpackPluginBun, zipEntry,
} from "./bundled-binaries";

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
    // The permission window lies inside the screen app and is copied with it.
    const signed = RESOURCE_BINARIES.filter((b) => b.identifier !== CORE_IDENTIFIERS[0] && !b.file.startsWith(`${SCREEN_APP_FILE}/`));
    expect(engineSidecars("darwin").map((s) => s.file).sort()).toEqual(signed.map((b) => b.file).sort());
    expect(engineSidecars("darwin").at(-1)).toEqual({ file: "MOSS Screen.app", identifier: { dist: "com.waifucave.moss.screen", dev: "com.waifucave.moss.screen.dev" }, optional: true, folder: true });
    for (const s of engineSidecars("darwin")) expect(signed.find((b) => b.file === s.file)?.identifier as string | undefined).toBe(s.identifier.dist);
    // The dev identifiers are the dist ones with `.dev`, which the dev daemon signs its own copies under.
    for (const s of engineSidecars("darwin")) expect(s.identifier.dev).toBe(`${s.identifier.dist}.dev`);
    // Windows and Linux ship the plugin Bun and the link sidecar, not the holder; Linux also lists the optional screen helper.
    expect(engineSidecars("linux").map((s) => s.file)).toEqual(["moss-plugin-bun", "moss-link", "moss-screen"]);
    expect(engineSidecars("win32").map((s) => s.file)).toEqual(["moss-plugin-bun.exe", "moss-link.exe", "moss-conpty.exe", "moss-screen.exe", "srt-win.exe", "moss-mount.exe", WINFSP_PIN.file]);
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
    expect(bundledBinaryProblems(dir, "darwin-arm64", { kind: "dist", identifierOf: (p) => (p.endsWith(HOLDER_FILE) ? "com.waifucave.moss.core.process-holder" : "bun") })).toEqual(["moss-plugin-bun is signed as bun, not com.waifucave.moss.core.plugin-bun", requiredScreenProblem(dir, "darwin-arm64")!]);
    // Without a kind the screen app is not looked at (a plain gate asks for the files only); a release's gate asks for it (below).
    expect(bundledBinaryProblems(dir, "darwin-arm64", { identifierOf: (p) => (p.endsWith(HOLDER_FILE) ? "com.waifucave.moss.core.process-holder" : "com.waifucave.moss.core.plugin-bun") })).toEqual([]);
    expect(bundledBinaryProblems(dir, "darwin-arm64", { identifierOf: () => undefined })).toHaveLength(2);
  });
  test("Linux and Windows need plugin Bun beside the core", () => {
    expect(bundledBinaryProblems(dir, "linux-x64")).toEqual([]);
    expect(bundledBinaryProblems(dir, "windows-x64")).toEqual([`moss-plugin-bun.exe is missing from ${dir} (plugins could not run)`]);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("plain Bun's zip", () => {
  // Rows that reach the fetcher say so in their env: a download on purpose.
  const downloads = { MOSS_BUN_DOWNLOAD: "1" };
  test("a download that doesn't match the pinned SHA-256 is refused and never cached", async () => {
    const cache = mkdtempSync(join(tmpdir(), "moss-bun-cache-"));
    try {
      await expect(pluginBunZip("linux-x64", async () => new TextEncoder().encode("not bun"), cache, downloads)).rejects.toThrow("nothing staged");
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
      await expect(pluginBunZip("linux-x64", async () => { fetched++; return bytes; }, cache, downloads)).rejects.toThrow(createHash("sha256").update(bytes).digest("hex"));
      expect(fetched).toBe(1);
    } finally {
      rmSync(cache, { recursive: true, force: true });
    }
  });
  test("a cache miss with a throwaway HOME and MOSS_BUN_CACHE naming an empty folder is refused, naming the existing cache folder, and nothing is fetched", async () => {
    if (process.platform === "win32") return; // Windows is not asked: the rule is for the Unix cache folders
    const cache = mkdtempSync(join(tmpdir(), "moss-bun-cache-"));
    const home = mkdtempSync(join(tmpdir(), "moss-bun-home-"));
    try {
      // The passwd home, as the shell's `~name` reads it (not os.userInfo(), which follows $HOME under Bun).
      const account = spawnSync("sh", ["-c", 'eval "echo ~$(id -un)"'], { encoding: "utf8", env: { ...process.env, HOME: "/nonexistent" } }).stdout.trim();
      let fetched = 0;
      const env = { HOME: home, MOSS_BUN_CACHE: cache };
      await expect(pluginBunZip("linux-x64", async () => { fetched++; return new Uint8Array(); }, cache, env)).rejects.toThrow(
        `MOSS_BUN_CACHE (${cache}) does not hold the plugin Bun ${PLUGIN_BUN.version} zip (bun-linux-x64.zip): set MOSS_BUN_CACHE to your existing cache folder (${account}/${process.platform === "linux" ? ".cache" : "Library/Caches"}/moss-bun), or MOSS_BUN_DOWNLOAD=1 to download on purpose`,
      );
      expect(fetched).toBe(0);
      expect(existsSync(join(cache, PLUGIN_BUN.version))).toBe(false);
    } finally {
      rmSync(cache, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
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

const MACHO = new Uint8Array([0xcf, 0xfa, 0xed, 0xfe, 0x0c, 0x00, 0x00, 0x01]);

describe("MOSS Screen.app", () => {
  const root = mkdtempSync(join(tmpdir(), "moss-screen-app-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  let n = 0;
  const fresh = (): string => { const d = join(root, `t${n++}`); mkdirSync(d, { recursive: true }); return d; };
  /** A stand-in for the built helper: a file that starts like a Mach-O. */
  const fakeExe = (dir: string): string => { const exe = join(dir, "moss-screen-built"); writeFileSync(exe, MACHO); return exe; };
  const both = (dir: string) => ({ exe: fakeExe(dir), guide: fakeExe(dir) });
  const sh = (cmd: string[], cwd: string) => ({ status: 0, stdout: "", stderr: "", cmd, cwd });

  test("the engine's lookup and the release build name one folder; the identifiers are the agreed ones, dev is dist plus .dev", () => {
    expect(SCREEN_APP_FILE).toBe(SCREEN_APP_NAME);
    expect(SCREEN_APP_FILE).toBe("MOSS Screen.app");
    expect(SCREEN_IDENTIFIER).toEqual({ dist: "com.waifucave.moss.screen", dev: "com.waifucave.moss.screen.dev" });
    expect(screenAppNames("dist")).toEqual({ identifier: "com.waifucave.moss.screen", name: "MOSS Screen" });
    expect(screenAppNames("dev")).toEqual({ identifier: "com.waifucave.moss.screen.dev", name: "MOSS Screen Dev" });
    expect(Object.values(SCREEN_IDENTIFIER).every((id) => !(CORE_IDENTIFIERS as readonly string[]).includes(id))).toBe(true);
    // Only a Mac on Apple silicon ships it, as a folder; the file lists are unchanged.
    expect(bundledFolders("darwin-arm64")).toEqual(["MOSS Screen.app"]);
    for (const t of ["linux-x64", "linux-arm64", "windows-x64"] as const) expect(bundledFolders(t)).toEqual([]);
  });

  test("the Info.plist: the identifier, the name, the executable, the version from VERSION, no Dock icon, macOS 14", () => {
    const version = readFileSync(join(ROOT, "VERSION"), "utf8").trim();
    const plist = screenInfoPlist(version, "dist");
    const key = (k: string) => new RegExp(`<key>${k}</key>\\s*(?:<string>([^<]*)</string>|<(true|false)/>)`).exec(plist);
    expect(key("CFBundleIdentifier")![1]).toBe("com.waifucave.moss.screen");
    expect(key("CFBundleName")![1]).toBe("MOSS Screen");
    expect(key("CFBundleExecutable")![1]).toBe("moss-screen");
    expect(key("CFBundlePackageType")![1]).toBe("APPL");
    expect(key("CFBundleShortVersionString")![1]).toBe(version);
    expect(key("CFBundleVersion")![1]).toBe(version);
    expect(key("LSUIElement")![2]).toBe("true");
    expect(key("LSMinimumSystemVersion")![1]).toBe("14.0");
    expect(plist.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    const dev = screenInfoPlist("1.2.3", "dev");
    expect(dev).toContain("<string>com.waifucave.moss.screen.dev</string>");
    expect(dev).toContain("<key>CFBundleName</key><string>MOSS Screen Dev</string>");
    expect(dev).not.toContain("<string>com.waifucave.moss.screen</string>");
    // A version that is not a release number is never written into a plist.
    for (const bad of ["", "1.2", "1.2.3<", "x"]) expect(() => screenInfoPlist(bad, "dist")).toThrow("not a version");
  });

  test("the build line: release, arm64 only, the package's one product, no builder paths in it; the binary is found for the same configuration", () => {
    expect(screenBuildArgs()).toEqual(["swift", "build", "-c", "release", "--arch", "arm64", "--package-path", "native/screen/macos", "--product", "moss-screen", "-Xswiftc", "-gnone", "-Xlinker", "-S", "-Xlinker", "-x"]);
    expect(screenBinPathArgs()).toEqual(["swift", "build", "-c", "release", "--arch", "arm64", "--package-path", "native/screen/macos", "--show-bin-path"]);
  });

  test("the app is laid out as a bundle around the built helper, replacing any earlier one", () => {
    const dir = fresh();
    const app = join(dir, "daemon", SCREEN_APP_FILE);
    mkdirSync(join(app, "Contents", "Stale"), { recursive: true });
    layOutScreenApp(app, both(dir), "1.2.3", "dist");
    expect(existsSync(join(app, "Contents", "Stale"))).toBe(false);
    expect([...readFileSync(join(app, "Contents", "MacOS", "moss-screen"))]).toEqual([...MACHO]);
    expect(statSync(join(app, "Contents", "MacOS", "moss-screen")).mode & 0o777).toBe(0o755);
    expect(readFileSync(join(app, "Contents", "Info.plist"), "utf8")).toBe(screenInfoPlist("1.2.3", "dist"));
    expect(statSync(join(app, GUIDE_FILE)).mode & 0o777).toBe(0o755);
    expect(guideBinary(join(app, "Contents", "MacOS", "moss-screen"))).toBe(join(app, GUIDE_FILE));
  });

  test("it wears OpenSky's logo, in a release and in dev; the icon is beside what macOS knows it by, and changes none of that", () => {
    expect(SCREEN_ICON).toBe("assets/brand/opensky/helper.icns");
    const icon = readFileSync(join(import.meta.dir, "..", SCREEN_ICON));
    for (const kind of ["dist", "dev"] as const) {
      const dir = fresh(), app = join(dir, SCREEN_APP_FILE), plist = () => readFileSync(join(app, "Contents", "Info.plist"), "utf8");
      layOutScreenApp(app, both(dir), "1.2.3", kind);
      const before = plist();
      layOutScreenApp(app, both(dir), "1.2.3", kind, join(import.meta.dir, "..", SCREEN_ICON));
      expect(readFileSync(join(app, "Contents", "Resources", "icon.icns")).equals(icon)).toBe(true);
      expect(plist()).toBe(before);
      expect(before).toContain("<key>CFBundleIconFile</key><string>icon</string>");
      expect(before).toContain(`<key>CFBundleIdentifier</key><string>${screenAppNames(kind).identifier}</string>`);
    }
  });

  test("the permission window is a program of its own: its identifier is never MOSS Screen's, and it is signed first", () => {
    expect(guideAdhocSignArgs("/o/MOSS Screen.app", "dist")).toEqual(["codesign", "--force", "--options", "runtime", "--identifier", "com.waifucave.moss.guide", "--sign", "-", "/o/MOSS Screen.app/Contents/Helpers/moss-guide"]);
    expect(guideDevSignArgs("/o/MOSS Screen.app", "A".repeat(40))).toEqual(["codesign", "--force", "--sign", "A".repeat(40), "--options", "runtime", "--timestamp=none", "--identifier", "com.waifucave.moss.guide.dev", "/o/MOSS Screen.app/Contents/Helpers/moss-guide"]);
    expect(() => guideDevSignArgs("x", "Apple Development: Someone")).toThrow("SHA-1");
  });

  test("signing: ad hoc under the profile's identifier with the hardened runtime and no entitlements, the whole bundle at once; dev's re-sign uses the dev identity without a timestamp", () => {
    expect(screenAdhocSignArgs("/o/MOSS Screen.app", "dist")).toEqual(["codesign", "--force", "--options", "runtime", "--identifier", "com.waifucave.moss.screen", "--sign", "-", "/o/MOSS Screen.app"]);
    expect(screenAdhocSignArgs("/o/MOSS Screen.app", "dev").slice(4, 6)).toEqual(["--identifier", "com.waifucave.moss.screen.dev"]);
    expect(screenDevSignArgs("/o/MOSS Screen.app", "A".repeat(40))).toEqual(["codesign", "--force", "--sign", "A".repeat(40), "--options", "runtime", "--timestamp=none", "--identifier", "com.waifucave.moss.screen.dev",
      '-r=designated => identifier "com.waifucave.moss.screen.dev" and anchor apple generic and certificate leaf[subject.OU] = "37N77U9RSZ"', "/o/MOSS Screen.app"]);
    for (const a of [screenAdhocSignArgs("x", "dist"), screenDevSignArgs("x", "A".repeat(40))]) expect(a).not.toContain("--entitlements");
    expect(() => screenDevSignArgs("x", "Apple Development: Someone")).toThrow("SHA-1");
  });

  test("swift counts as there only when the developer tools are: the stub on the PATH is not enough", () => {
    const tools = (status: number) => () => ({ status, stdout: "", stderr: "" });
    expect(findSwift({ which: () => null, run: () => { throw new Error("must not run"); } })).toBeNull();
    expect(findSwift({ which: () => "/usr/bin/swift", run: tools(2) })).toBeNull();
    expect(findSwift({ which: () => "/usr/bin/swift", run: tools(0) })).toBe("/usr/bin/swift");
    const asked: string[][] = [];
    findSwift({ which: () => "/usr/bin/swift", run: (cmd) => { asked.push(cmd); return { status: 0, stdout: "", stderr: "" }; } });
    expect(asked).toEqual([["xcode-select", "-p"]]);
  });

  test("a path of the builder's in the executable is seen (the release's name scan would refuse it)", () => {
    const bytes = new TextEncoder().encode("\0abc\0/Users/someone/checkout/native/screen/macos/Sources/main.swift\0");
    expect(holdsPath(bytes, "/Users/someone/checkout")).toBe(true);
    expect(holdsPath(bytes, "/Users/other")).toBe(false);
    expect(holdsPath(bytes, "")).toBe(false);
  });

  test("buildScreenApp: swift missing is said in one line and leaves no earlier app behind; a failing build is an error, never a skip", () => {
    const dir = fresh();
    const out = join(dir, SCREEN_APP_FILE);
    layOutScreenApp(out, both(dir), "1.0.0", "dist");
    const skipped = buildScreenApp({ root: dir, out, version: "1.2.3", kind: "dist", swift: null, run: () => { throw new Error("must not run"); } });
    expect(skipped).toEqual({ ok: false, reason: "swift isn't installed on this machine" });
    expect(existsSync(out)).toBe(false);
    expect(() => buildScreenApp({ root: dir, out, version: "1.2.3", kind: "dist", swift: "/usr/bin/swift", run: (cmd, cwd) => ({ ...sh(cmd, cwd), status: 1, stderr: "error: boom" }) })).toThrow("swift build failed");
  });

  test("buildScreenApp: builds, finds the binary with --show-bin-path, lays the app out and signs it ad hoc; commands run from the repository root", () => {
    const dir = fresh();
    const bin = join(dir, ".build", "arm64-apple-macosx", "release");
    mkdirSync(bin, { recursive: true });
    for (const f of ["moss-screen", "moss-guide"]) writeFileSync(join(bin, f), MACHO);
    const out = join(dir, "dist", SCREEN_APP_FILE);
    const seen: { cmd: string[]; cwd: string }[] = [];
    const result = buildScreenApp({
      root: dir, out, version: "1.2.3", kind: "dev", swift: "/usr/bin/swift",
      run: (cmd, cwd) => { seen.push({ cmd, cwd }); return { ...sh(cmd, cwd), stdout: cmd.includes("--show-bin-path") ? `${bin}\n` : "" }; },
    });
    expect(result).toEqual({ ok: true, holdsBuilderPath: false });
    expect(seen.map((s) => s.cmd)).toEqual([screenBuildArgs(), screenBuildArgs("moss-guide"), screenBinPathArgs(), guideAdhocSignArgs(out, "dev"), screenAdhocSignArgs(out, "dev")]);
    expect(seen.every((s) => s.cwd === dir)).toBe(true);
    expect(readFileSync(join(out, "Contents", "Info.plist"), "utf8")).toBe(screenInfoPlist("1.2.3", "dev"));
    expect([...readFileSync(join(out, "Contents", "MacOS", "moss-screen"))]).toEqual([...MACHO]);
    // An executable that names the checkout says so.
    writeFileSync(join(bin, "moss-screen"), Buffer.concat([Buffer.from(MACHO), Buffer.from(`${dir}/native/screen/macos/Sources/main.swift\0`)]));
    expect(buildScreenApp({ root: dir, out, version: "1.2.3", kind: "dev", swift: "/usr/bin/swift", run: (cmd, cwd) => ({ ...sh(cmd, cwd), stdout: cmd.includes("--show-bin-path") ? `${bin}\n` : "" }) })).toEqual({ ok: true, holdsBuilderPath: true });
    writeFileSync(join(bin, "moss-screen"), MACHO);
  });

  test("buildScreenApp: a part is compiled under its own entry, named from the repository root, and linked into the app's program alone; an app without it is refused", () => {
    const dir = fresh();
    const bin = join(dir, "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "moss-guide"), MACHO);
    writeFileSync(join(bin, "moss-screen"), Buffer.concat([Buffer.from(MACHO), Buffer.from("_moss_part_sky\0")]));
    const seen: string[][] = [];
    const build = () => buildScreenApp({
      root: dir, out: join(dir, "dist", SCREEN_APP_FILE), version: "1.2.3", kind: "dist", swift: "/usr/bin/swift", parts: [{ name: "sky", source: join(dir, "dist", "Sky.swift") }],
      run: (cmd, cwd) => { seen.push(cmd); return { ...sh(cmd, cwd), stdout: cmd.includes("--show-bin-path") ? `${bin}\n` : "" }; },
    });
    expect(build().ok).toBe(true);
    const object = join("native", "screen", "macos", ".build", "parts", "sky.o");
    expect(seen[0]).toEqual(screenPartArgs({ name: "sky", source: join("dist", "Sky.swift") }, object));
    expect(seen[0]!.join(" ")).toContain("-Xfrontend -entry-point-function-name -Xfrontend moss_part_sky");
    expect(seen[1]).toEqual(screenBuildArgs("moss-screen", [{ name: "sky", object: join(dir, object) }]));
    expect(seen[1]!.slice(-6)).toEqual(["-Xlinker", join(dir, object), "-Xlinker", "-u", "-Xlinker", "_moss_part_sky"]);
    expect(seen[2]).toEqual(screenBuildArgs("moss-guide"));
    writeFileSync(join(bin, "moss-screen"), MACHO);
    expect(build).toThrow("built without its part sky");
  });

  test("staging takes files and folders from the build folder; a folder's links stay links, a missing entry is skipped, the chmod pass leaves folders alone", () => {
    const built = fresh(), staged = fresh();
    writeFileSync(join(built, "moss-plugin-bun"), "bun");
    writeFileSync(join(built, "moss-process-holder"), "holder");
    layOutScreenApp(join(built, SCREEN_APP_FILE), both(built), "1.2.3", "dist");
    symlinkSync("Info.plist", join(built, SCREEN_APP_FILE, "Contents", "link"));
    expect(stageBuilt(built, staged, "darwin-arm64")).toEqual(["moss-plugin-bun", "moss-process-holder", "MOSS Screen.app"]);
    expect(readFileSync(join(staged, "moss-plugin-bun"), "utf8")).toBe("bun");
    expect([...readFileSync(join(staged, SCREEN_APP_FILE, "Contents", "MacOS", "moss-screen"))]).toEqual([...MACHO]);
    expect(statSync(join(staged, SCREEN_APP_FILE, "Contents", "MacOS", "moss-screen")).mode & 0o777).toBe(0o755);
    expect(lstatSync(join(staged, SCREEN_APP_FILE, "Contents", "link")).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(staged, SCREEN_APP_FILE, "Contents", "link"))).toBe("Info.plist");
    chmodSync(join(staged, "moss-plugin-bun"), 0o600);
    chmodStaged(staged);
    expect(statSync(join(staged, "moss-plugin-bun")).mode & 0o777).toBe(0o755);
    expect(statSync(join(staged, "moss-process-holder")).mode & 0o777).toBe(0o755);
    expect(existsSync(join(staged, SCREEN_APP_FILE, "Contents", "Info.plist"))).toBe(true);
    // A build folder without the app stages the files only (a dev build without swift).
    const none = fresh(), into = fresh();
    writeFileSync(join(none, "moss-plugin-bun"), "bun");
    expect(stageBuilt(none, into, "darwin-arm64")).toEqual(["moss-plugin-bun"]);
    expect(stageBuilt(none, fresh(), "linux-x64")).toEqual(["moss-plugin-bun"]);
  });

  test("a macOS release refuses a stage without the app, naming it; other targets don't ask", () => {
    const dir = fresh();
    expect(requiredScreenProblem(dir, "darwin-arm64")).toBe(`MOSS Screen.app is missing from ${dir} (the screen helper's app: a macOS release is never built without it; build it with scripts/build-daemon.ts on a Mac with swift)`);
    layOutScreenApp(join(dir, SCREEN_APP_FILE), both(dir), "1.2.3", "dist");
    expect(requiredScreenProblem(dir, "darwin-arm64")).toBeUndefined();
    expect(requiredScreenProblem(fresh(), "linux-x64")).toBeUndefined();
    expect(requiredScreenProblem(fresh(), "windows-x64")).toBeUndefined();
  });

  test("the package gate checks the app for a release: present, a Mach-O, the dist identifier in its Info.plist and in its signature", () => {
    const dir = fresh();
    for (const f of ["moss-plugin-bun", HOLDER_FILE]) writeFileSync(join(dir, f), "x");
    const ids = (screen: string | null) => (p: string) => (p.endsWith(GUIDE_FILE) ? "com.waifucave.moss.guide" : p.endsWith(SCREEN_APP_FILE) ? screen ?? undefined : p.endsWith(HOLDER_FILE) ? "com.waifucave.moss.core.process-holder" : "com.waifucave.moss.core.plugin-bun");
    const gate = (screen: string | null = "com.waifucave.moss.screen") => bundledBinaryProblems(dir, "darwin-arm64", { kind: "dist", identifierOf: ids(screen) });
    expect(gate()).toEqual([requiredScreenProblem(dir, "darwin-arm64")!]);
    const app = join(dir, SCREEN_APP_FILE);
    layOutScreenApp(app, both(dir), "1.2.3", "dist");
    expect(gate()).toEqual([]);
    expect(gate(null)).toEqual([`${SCREEN_APP_FILE} is not signed`]);
    expect(gate("com.waifucave.moss.core")).toEqual([`${SCREEN_APP_FILE} is signed as the core (com.waifucave.moss.core): the Keychain items would trust it`]);
    expect(gate("com.waifucave.moss.screen.dev")).toEqual([`${SCREEN_APP_FILE} is signed as com.waifucave.moss.screen.dev, not com.waifucave.moss.screen`]);
    // Its Info.plist names the dev identifier: not the release's app.
    writeFileSync(join(app, "Contents", "Info.plist"), screenInfoPlist("1.2.3", "dev"));
    expect(gate()).toEqual([`${SCREEN_APP_FILE}'s Info.plist names com.waifucave.moss.screen.dev, not com.waifucave.moss.screen`]);
    writeFileSync(join(app, "Contents", "Info.plist"), screenInfoPlist("1.2.3", "dist"));
    // The executable is not a Mach-O, or is missing.
    writeFileSync(join(app, "Contents", "MacOS", "moss-screen"), "#!/bin/sh\n");
    expect(gate()).toEqual([`${SCREEN_APP_FILE}/Contents/MacOS/moss-screen is not a Mach-O executable`]);
    rmSync(join(app, "Contents", "MacOS", "moss-screen"));
    expect(gate()).toEqual([`${SCREEN_APP_FILE}/Contents/MacOS/moss-screen is missing`]);
    // The permission window under MOSS Screen's own identifier, or missing.
    layOutScreenApp(app, both(dir), "1.2.3", "dist");
    expect(bundledBinaryProblems(dir, "darwin-arm64", { kind: "dist", identifierOf: (p) => (p.endsWith(GUIDE_FILE) ? "com.waifucave.moss.screen" : ids("com.waifucave.moss.screen")(p)) })).toEqual([`${SCREEN_APP_FILE}/${GUIDE_FILE} is signed as com.waifucave.moss.screen, not as com.waifucave.moss.guide`]);
    rmSync(join(app, GUIDE_FILE));
    expect(gate()).toEqual([`${SCREEN_APP_FILE}/${GUIDE_FILE} is missing`]);
    // The dev kind wants the dev identifier.
    layOutScreenApp(app, both(dir), "1.2.3", "dev");
    expect(bundledBinaryProblems(dir, "darwin-arm64", { kind: "dev", identifierOf: (p) => (p.endsWith(GUIDE_FILE) ? "com.waifucave.moss.guide.dev" : p.endsWith(SCREEN_APP_FILE) ? "com.waifucave.moss.screen.dev" : p.endsWith(HOLDER_FILE) ? "com.waifucave.moss.core.process-holder.dev" : "com.waifucave.moss.core.plugin-bun.dev") })).toEqual([]);
    // Linux and Windows have none, and ask for none.
    expect(bundledBinaryProblems(dir, "linux-x64", { kind: "dist" })).toEqual([]);
  });
});
