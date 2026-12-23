import { describe, expect, test } from "bun:test";
import { chmodSync, readFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { darwinTest } from "../../packages/core/test/helpers/darwin-only";
import { openDeepZip, attachWithRetry, diskImageState, MOSS_NAME_SCAN_EXCLUSIONS, countFiles, formatOf, DMG_ROOT_LINKS, nameGuardPath, runNameScan, walkTree } from "./name-scan";
import { untilDetached } from "../../packages/core/test/helpers/until-detached";
import { ATTACH_WAITS } from "./disk-image";

// A stand-in guard with the real one's interface (`<guard> artifacts <paths…>`, non-zero on a hit), looking for a
// planted word that is nobody's name.
const PLANTED = "PLANTED-IDENTITY-PROBE";
const guardScript = `#!/bin/bash\n[ "$1" = artifacts ] || exit 2\nshift\nif grep -rIl --binary-files=text "${PLANTED}" "$@" >/dev/null 2>&1; then exit 1; fi\nexit 0\n`;

/** A real (deflated) zip of `inside` at `file`: an installer the scan has to open to read. */
function zipOf(file: string, inside: string): void {
  const src = mkdtempSync(join(tmpdir(), "moss-name-scan-zip-"));
  writeFileSync(join(src, "inside.txt"), inside);
  const r = Bun.spawnSync(["bsdtar", "-a", "-cf", file, "-C", src, "inside.txt"]);
  rmSync(src, { recursive: true, force: true });
  if (r.exitCode !== 0) throw new Error(`bsdtar: ${r.stderr.toString()}`);
}

function release(): string {
  const out = mkdtempSync(join(tmpdir(), "moss-name-scan-"));
  mkdirSync(join(out, "mac-arm64", "MOSS Code.app", "Contents", "Resources", "daemon"), { recursive: true });
  writeFileSync(join(out, "mac-arm64", "MOSS Code.app", "Contents", "Resources", "daemon", "moss-core"), "core bytes");
  writeFileSync(join(out, "mac-arm64", "MOSS Code.app", "Contents", "Resources", "daemon", "moss-plugin-bun"), "bun bytes");
  zipOf(join(out, "MOSS-Code-1.0.0-mac.zip"), "installer bytes");
  writeFileSync(join(out, "latest-mac.yml"), "version: 1.0.0\n");
  return out;
}

describe("the release's identity scan", () => {
  if (process.platform === "win32") return;
  const work = mkdtempSync(join(tmpdir(), "moss-name-guard-"));
  const guard = join(work, "guard.sh");
  writeFileSync(guard, guardScript);
  chmodSync(guard, 0o755);

  // The output directory is itself depth one. Reproduce the installer ZIP,
  // gzip member, tar and device model ZIP, keeping the model's real extension.
  function modelInstaller(payload: string, extra = false) {
    const out = mkdtempSync(join(tmpdir(), "moss-model-dist-"));
    const src = mkdtempSync(join(tmpdir(), "moss-model-src-"));
    try {
      const pack = (file: string, ...args: string[]) => {
        const r = Bun.spawnSync(["bsdtar", "-cf", file, ...args], { cwd: src });
        if (r.exitCode) throw new Error(r.stderr.toString());
      };
      writeFileSync(join(src, "texture.bin"), payload);
      if (extra) pack("inner.zip", "--format=zip", "texture.bin");
      pack("device.usdz", "--format=zip", extra ? "inner.zip" : "texture.bin");
      const dir = "MOSS Code.app/Contents/Resources/preview";
      mkdirSync(join(src, dir), { recursive: true });
      pack(dir + "/pin.tar.gz", "-z", "device.usdz");
      pack(join(out, "MOSS-Code-test-mac.zip"), "--format=zip", "MOSS Code.app");
      return out;
    } finally { rmSync(src, { recursive: true, force: true }); }
  }

  test("the unsigned CI probe and the local scanner read the device model in the installer, down to its texture", () => {
    const probe = join(import.meta.dir, "ci-name-guard.sh");
    for (const planted of [false, true]) {
      const out = modelInstaller("padding ".repeat(1000) + (planted ? PLANTED : "clean"));
      try {
        expect(readFileSync(join(out, "MOSS-Code-test-mac.zip")).includes(PLANTED)).toBe(false);
        for (const check of [guard, probe]) {
          const scan = () => runNameScan(out, { required: true, guard: check, quiet: true, localMac: check === probe });
          if (planted) expect(scan).toThrow("the identity scan found a hit");
          else expect(scan().ran).toBe(true);
        }
      } finally { rmSync(out, { recursive: true, force: true }); }
    }
  }, 30_000);

  test("the last ZIP level shares cumulative entry and expanded byte budgets across siblings", () => {
    const dir = mkdtempSync(join(tmpdir(), "moss-depth-limit-"));
    try {
      const file = join(dir, "model.zip");
      zipOf(file, "x".repeat(8192));
      const size = readFileSync(file).length;
      const budget = { entries: 1, bytes: 2 * (size + 8192) };
      openDeepZip(file, join(dir, "first"), budget);
      expect(budget).toEqual({ entries: 0, bytes: size + 8192 });
      expect(() => openDeepZip(file, join(dir, "second"), budget)).toThrow("entry limit");
      expect(() => openDeepZip(file, join(dir, "large"), { entries: 1, bytes: size + 8191 })).toThrow("expanded byte limit");
      // A tiny advertised size must not let a larger deflated body through.
      const bytes = readFileSync(file);
      bytes.writeUInt32LE(1, bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 1, 2])) + 24);
      writeFileSync(file, bytes);
      expect(() => openDeepZip(file, join(dir, "forged"), { entries: 1, bytes: size + 1 })).toThrow();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("another archive in a model still fails closed", () => {
    const out = modelInstaller("clean", true);
    try {
      expect(() => runNameScan(out, { required: true, guard, quiet: true })).toThrow(/inner\.zip nests deeper/);
    } finally { rmSync(out, { recursive: true, force: true }); }
  });

  test("a clean release passes, and every file is scanned", () => {
    const out = release();
    try {
      const r = runNameScan(out, { required: true, guard, quiet: true });
      expect(r.ran && r.scanned === r.total && r.total === 4).toBe(true);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

  test("a planted hit anywhere in the release fails it: in resources/daemon, an update file, and inside an installer", () => {
    for (const where of [["mac-arm64", "MOSS Code.app", "Contents", "Resources", "daemon", "moss-plugin-bun"], ["latest-mac.yml"]]) {
      const out = release();
      try {
        writeFileSync(join(out, ...where), `bytes ${PLANTED} bytes`);
        expect(() => runNameScan(out, { required: true, guard, quiet: true })).toThrow("the identity scan found a hit");
      } finally {
        rmSync(out, { recursive: true, force: true });
      }
    }
    // Deflated inside the zip, so only opening it finds it (the scanner is #209's, which opens every archive).
    const out = release();
    try {
      rmSync(join(out, "MOSS-Code-1.0.0-mac.zip"));
      zipOf(join(out, "MOSS-Code-1.0.0-mac.zip"), `${"padding ".repeat(200)}${PLANTED}${" padding".repeat(200)}`);
      expect(() => runNameScan(out, { required: true, guard, quiet: true })).toThrow("the identity scan found a hit");
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

  // First among the rows that use `hdiutil`: the two rows below attach text that is no image, and the disk-image service has seen nothing yet when this one runs.
  darwinTest("a real dmg with its Applications link scans clean, and a planted hit inside it still fails", async () => {
    for (const planted of [false, true]) {
      // Nothing of an earlier row may still be attached: a mount that was left would be what the service refuses to serve a second one for.
      await untilDetached(attachedHere, "an earlier row's dmg");
      const out = mkdtempSync(join(tmpdir(), "moss-name-scan-dmg-"));
      const src = mkdtempSync(join(tmpdir(), "moss-name-scan-dmg-src-"));
      try {
        writeFileSync(join(src, "readme.txt"), planted ? PLANTED : "app bytes");
        symlinkSync("/Applications", join(src, "Applications"));
        const made = Bun.spawnSync(["hdiutil", "create", "-srcfolder", src, "-format", "UDZO", "-volname", "MOSS Code", join(out, "MOSS-Code-1.0.0.dmg")]);
        if (made.exitCode !== 0) throw new Error(`hdiutil create (exit ${made.exitCode}): ${made.stderr.toString()}${made.stdout.toString()}`);
        if (planted) expect(() => runNameScan(out, { required: true, guard, quiet: true })).toThrow("the identity scan found a hit");
        else expect(runNameScan(out, { required: true, guard, quiet: true }).ran).toBe(true);
      } finally {
        rmSync(src, { recursive: true, force: true });
        rmSync(out, { recursive: true, force: true });
      }
      // The scan let go of its mount (by its exact mount point) before the next image is made; the system's detach may still be finishing.
      await untilDetached(attachedHere, "the scan's dmg");
    }
    // Two scans, each of which may wait out a busy disk-image service (disk-image.ts ATTACH_WAITS, about 75 s): 36.9 s were measured with 15 s of waits.
  }, 300_000);

  test("an installer the scan can't open fails it (never read raw only)", () => {
    const out = release();
    try {
      writeFileSync(join(out, "MOSS-Code-1.0.0.dmg"), "not a disk image");
      expect(() => runNameScan(out, { required: true, guard, quiet: true })).toThrow("couldn't read the whole built release");
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

  darwinTest("a disk image that won't mount says why: hdiutil's own words are in the problem, not only that it didn't open", () => {
    const out = release();
    try {
      writeFileSync(join(out, "MOSS-Code-1.0.0.dmg"), "not a disk image");
      expect(() => runNameScan(out, { required: true, guard, quiet: true })).toThrow(/doesn't open for the scan \(hdiutil exit \d+: /);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

  test("a signed release fails closed without the guard; an unsigned one says it skipped", () => {
    const out = release();
    try {
      expect(() => runNameScan(out, { required: true, guard: join(work, "nope.sh") })).toThrow("never ships unscanned");
      expect(runNameScan(out, { required: false, guard: join(work, "nope.sh") })).toEqual({ ran: false, reason: `no name guard at ${join(work, "nope.sh")}` });
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

  test("an exclusion still keeps the partition whole, and symlinks are neither counted nor followed", () => {
    const out = release();
    try {
      // A relative link: its name and target are read, it is never followed (an absolute one fails the scan).
      symlinkSync("MOSS-Code-1.0.0-mac.zip", join(out, "link.zip"));
      expect(countFiles([out])).toBe(4);
      const r = runNameScan(out, { required: true, guard, quiet: true, exclusions: [/^MOSS-Code-1\.0\.0-mac\.zip$/] });
      expect(r.ran && r.scanned === 3 && r.total === 4).toBe(true);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

  // A dmg's drag-to-install link (electron-builder's): `Applications` → `/Applications` at the image's root. The first
  // signed build's scan refused it as an absolute link.
  test("a disk image's root Applications link to /Applications is allowed; any other absolute link still isn't", () => {
    const root = mkdtempSync(join(tmpdir(), "moss-name-scan-links-"));
    try {
      symlinkSync("/Applications", join(root, "Applications"));
      mkdirSync(join(root, "sub"));
      symlinkSync("/Applications", join(root, "sub", "Applications"));
      symlinkSync("/etc", join(root, "etc"));
      expect(walkTree(root, DMG_ROOT_LINKS).problems).toEqual(["etc links to an absolute path (/etc)", "sub/Applications links to an absolute path (/Applications)"]);
      expect(walkTree(root).problems).toContain("Applications links to an absolute path (/Applications)");
      expect(DMG_ROOT_LINKS).toEqual({ Applications: "/Applications" });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("no exclusion ships yet, and the guard lives outside the repo", () => {
    expect(MOSS_NAME_SCAN_EXCLUSIONS).toEqual([]);
    expect(nameGuardPath({ HOME: "/Users/x" })).toBe("/Users/x/norma-private/git-hooks/name-guard.sh");
    expect(nameGuardPath({ HOME: "/Users/x", MOSS_NAME_GUARD: "/elsewhere/g.sh" })).toBe("/elsewhere/g.sh");
  });
});

/** The lines of `hdiutil info` that name one of this suite's own temp folders (an image or a mount point this test run made and left attached). */
function attachedHere(): string[] {
  const r = Bun.spawnSync(["hdiutil", "info"]);
  return r.exitCode !== 0 ? [] : r.stdout.toString().split("\n").filter((l) => l.includes("moss-name-scan"));
}

describe("what the scan takes for a tar archive", () => {
  test("a real archive is one; program text with the letters ustar at the same place is read raw", () => {
    const dir = mkdtempSync(join(tmpdir(), "moss-tar-sniff-"));
    try {
      mkdirSync(join(dir, "src"));
      writeFileSync(join(dir, "src", "inside.txt"), "inside\n");
      const made = Bun.spawnSync(["bsdtar", "-cf", join(dir, "real.bin"), "-C", join(dir, "src"), "inside.txt"]);
      expect(made.exitCode).toBe(0);
      expect(formatOf(join(dir, "real.bin"))).toBe("tar");
      // GNU's form of the mark: "ustar", two spaces, NUL.
      const gnu = new Uint8Array(512);
      gnu.set([...("ustar  ")].map((c) => c.charCodeAt(0)), 257);
      writeFileSync(join(dir, "gnu.bin"), gnu);
      expect(formatOf(join(dir, "gnu.bin"))).toBe("tar");
      // A source file that spells the mark out as text at that offset (as tar-stream's headers.js does).
      const text = "/".repeat(250) + ".from('ustar\\x20', 'binary')\n";
      expect(text.indexOf("ustar")).toBe(257);
      writeFileSync(join(dir, "headers.js"), text);
      expect(formatOf(join(dir, "headers.js"))).toBe("raw");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the disk-image attach is asked again while the service is busy", () => {
  const busy = { ok: false, why: "hdiutil exit 1: hdiutil: attach failed - Resource temporarily unavailable" };
  test("the state printed for a refused attach names the images and the disk-image processes by name and age only", () => {
    const out = diskImageState("image-path      : /tmp/moss-name-scan-dmg-1/MOSS-Code-1.0.0.dmg\n/dev/disk4s1  Apple_HFS  /tmp/x/0-MOSS-Code-1.0.0.dmg\n", [" 321 05:12 /System/Library/PrivateFrameworks/DiskImages.framework/Resources/diskimages-helper", "  77 00:01 /usr/bin/hdiutil", "  12 10:00 /bin/zsh -c secret=hunter2"].join("\n"));
    expect(out).toContain("image-path      : /tmp/moss-name-scan-dmg-1/MOSS-Code-1.0.0.dmg");
    expect(out).toContain("diskimages-helper (pid 321, running 05:12)");
    expect(out).toContain("hdiutil (pid 77, running 00:01)");
    expect(out).not.toContain("secret");
    expect(out).not.toContain("zsh");
    expect(diskImageState("", "")).toBe("hdiutil info:\n  (nothing)\ndisk-image processes:\n  (none)");
  });

  test("a stand-in attach that fails twice and then works: three tries, the waits taken, and it says so", () => {
    let calls = 0;
    const waits: number[] = [];
    const r = attachWithRetry(() => (++calls <= 2 ? busy : { ok: true, why: "" }), [1_000, 2_000, 4_000, 8_000], (ms) => waits.push(ms));
    expect(r).toEqual({ ok: true, why: "", tries: 3 });
    expect(waits).toEqual([1_000, 2_000]);
  });
  test("busy to the end: every wait taken, the last refusal kept, five tries said", () => {
    const waits: number[] = [];
    const r = attachWithRetry(() => busy, [1_000, 2_000, 4_000, 8_000], (ms) => waits.push(ms));
    expect(r.ok).toBe(false);
    expect(r.tries).toBe(5);
    expect(waits).toEqual([1_000, 2_000, 4_000, 8_000]);
    expect(r.why).toContain("temporarily unavailable");
  });
  test("any other refusal ends at once: one try, no wait; a first success is one try", () => {
    const waits: number[] = [];
    expect(attachWithRetry(() => ({ ok: false, why: "hdiutil exit 1: no mountable file systems" }), [1_000], (ms) => waits.push(ms)).tries).toBe(1);
    expect(waits).toEqual([]);
    expect(attachWithRetry(() => ({ ok: true, why: "" }), [1_000], (ms) => waits.push(ms)).tries).toBe(1);
  });
  // Run 49056933650: eleven minutes into a fresh runner the service still attached the simulator runtimes' images, and 15 s of waits ran out.
  test("by default the waits outlast a minute of a busy service, and stay bounded", () => {
    const total = ATTACH_WAITS.reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThanOrEqual(60_000);
    expect(total).toBeLessThanOrEqual(120_000);
    let waited = 0;
    const r = attachWithRetry(() => (waited < 60_000 ? busy : { ok: true, why: "" }), undefined, (ms) => { waited += ms; });
    expect(r.ok).toBe(true);
  });
});
