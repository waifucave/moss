// The tap and winget-pkgs folders a release's files are written into (scripts/release/package-manifests.ts), on a fake release listing.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installersOf } from "./artifacts";
import { inputProblems, neededFiles, packageManifestFiles, parseSums, placeholderSha, run, shaFromFolders, shaFromSums, writePackageManifests } from "./package-manifests";

const ROOT = join(import.meta.dir, "..", "..");
const VERSION = "1.111.1";

const fakeListing = (): string => neededFiles(VERSION).map((n, i) => `${String(i + 1).repeat(64).slice(0, 64)}  ${n}`).join("\n") + "\n";

describe("the checksum sources", () => {
  test("a shasum listing is read by file name, a bad line is refused, and a missing file is named", () => {
    const sums = parseSums(`${"ab".repeat(32)}  MOSS-1.0.0.dmg\n${"CD".repeat(32)} *dir/MOSS-Code-1.0.0.dmg\n\n`);
    expect(sums.get("MOSS-1.0.0.dmg")).toBe("ab".repeat(32));
    expect(sums.get("MOSS-Code-1.0.0.dmg")).toBe("cd".repeat(32));
    expect(() => parseSums("nonsense")).toThrow(/line 1/);
    expect(() => shaFromSums(sums)("other.dmg")).toThrow(/no checksum for other\.dmg/);
  });

  test("a local folder is hashed where it lies; a file in none of the folders is an error", () => {
    const dir = mkdtempSync(join(tmpdir(), "pm-folder-"));
    try {
      writeFileSync(join(dir, "a.bin"), "abc");
      expect(shaFromFolders([dir])("a.bin")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
      expect(() => shaFromFolders([dir])("b.bin")).toThrow(/not in/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("the written folders", () => {
  const files = packageManifestFiles(ROOT, VERSION, "2026-12-12", shaFromSums(parseSums(fakeListing())));

  test("the tap holds both casks and its README; winget-pkgs holds three manifests per app under the version folder", () => {
    expect(Object.keys(files).sort()).toEqual([
      "tap/Casks/moss-code.rb", "tap/Casks/moss.rb", "tap/README.md",
      `winget-pkgs/manifests/w/waifucave/MOSS/${VERSION}/waifucave.MOSS.installer.yaml`,
      `winget-pkgs/manifests/w/waifucave/MOSS/${VERSION}/waifucave.MOSS.locale.en-US.yaml`,
      `winget-pkgs/manifests/w/waifucave/MOSS/${VERSION}/waifucave.MOSS.yaml`,
      `winget-pkgs/manifests/w/waifucave/MOSSCode/${VERSION}/waifucave.MOSSCode.installer.yaml`,
      `winget-pkgs/manifests/w/waifucave/MOSSCode/${VERSION}/waifucave.MOSSCode.locale.en-US.yaml`,
      `winget-pkgs/manifests/w/waifucave/MOSSCode/${VERSION}/waifucave.MOSSCode.yaml`,
    ]);
  });

  test("each file carries its own app's checksum (dmg for the cask, installer for winget) and the version, with no slot left", () => {
    const sha = (name: string) => parseSums(fakeListing()).get(name)!;
    expect(files["tap/Casks/moss.rb"]).toContain(`sha256 "${sha(installersOf(VERSION, "mac", "moss")[0]!)}"`);
    expect(files["tap/Casks/moss-code.rb"]).toContain(`sha256 "${sha(installersOf(VERSION, "mac", "code")[0]!)}"`);
    const installer = files[`winget-pkgs/manifests/w/waifucave/MOSS/${VERSION}/waifucave.MOSS.installer.yaml`]!;
    expect(installer).toContain(`InstallerSha256: ${sha(installersOf(VERSION, "win", "moss")[0]!).toUpperCase()}`);
    expect(installer).toContain("ReleaseDate: 2026-12-12");
    expect(installer).toContain("InstallerType: nullsoft");
    for (const [path, text] of Object.entries(files)) expect(text, path).not.toMatch(/\{\{\w+\}\}/);
  });

  test("it writes to a new or empty folder only", () => {
    const out = mkdtempSync(join(tmpdir(), "pm-out-"));
    try {
      const written = writePackageManifests(join(out, "a"), files);
      expect(written).toHaveLength(9);
      expect(readFileSync(join(out, "a", "tap", "Casks", "moss.rb"), "utf8")).toBe(files["tap/Casks/moss.rb"]!);
      expect(() => writePackageManifests(join(out, "a"), files)).toThrow(/not empty/);
      mkdirSync(join(out, "empty"));
      expect(writePackageManifests(join(out, "empty"), files)).toHaveLength(9);
    } finally { rmSync(out, { recursive: true, force: true }); }
  });
});

describe("the command line", () => {
  const go = (argv: string[]) => { const log: string[] = [], err: string[] = []; const code = run(argv, (l) => log.push(l), (l) => err.push(l)); return { code, log: log.join("\n"), err: err.join("\n") }; };

  test("a listing and an --out folder write the tree; no source, two sources or an unknown flag print the usage", () => {
    const dir = mkdtempSync(join(tmpdir(), "pm-cli-"));
    try {
      const sums = join(dir, "SHA256SUMS");
      writeFileSync(sums, fakeListing());
      const r = go(["--version", VERSION, "--release-date", "2026-12-12", "--sums", sums, "--out", join(dir, "out")]);
      expect(r.code).toBe(0);
      expect(existsSync(join(dir, "out", "winget-pkgs", "manifests", "w", "waifucave", "MOSSCode", VERSION, "waifucave.MOSSCode.yaml"))).toBe(true);
      expect(go(["--version", VERSION, "--out", join(dir, "o2")]).code).toBe(1);
      expect(go(["--version", VERSION, "--release-date", "2026-12-12", "--sums", sums, "--placeholder", "--out", join(dir, "o3")]).err).toContain("usage");
      expect(go(["--bogus"]).err).toContain("unknown argument");
      // A listing that lacks a file fails with its name and writes nothing.
      writeFileSync(sums, fakeListing().split("\n").slice(1).join("\n"));
      const bad = go(["--version", VERSION, "--release-date", "2026-12-12", "--sums", sums, "--out", join(dir, "o4")]);
      expect(bad.code).toBe(1);
      expect(bad.err).toContain("no checksum for");
      expect(existsSync(join(dir, "o4"))).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("a bad version or a date that is not real is refused before anything is written", () => {
    expect(inputProblems("1.111.1", "2026-12-12")).toEqual([]);
    expect(inputProblems("1.11.1", undefined)[0]).toContain("--version");
    expect(inputProblems("1.111.1", "2026-02-30")[0]).toContain("--release-date");
    expect(inputProblems("1.111.1", "12/12/2026")[0]).toContain("--release-date");
    const dir = mkdtempSync(join(tmpdir(), "pm-bad-"));
    try {
      const sums = join(dir, "SHA256SUMS");
      writeFileSync(sums, fakeListing());
      const badVersion = go(["--version", "1.2", "--release-date", "2026-12-12", "--sums", sums, "--out", join(dir, "a")]);
      expect(badVersion.code).toBe(1);
      expect(badVersion.err).toContain("--version");
      const badDate = go(["--version", VERSION, "--release-date", "2026-13-01", "--sums", sums, "--out", join(dir, "b")]);
      expect(badDate.code).toBe(1);
      expect(badDate.err).toContain("--release-date");
      expect(existsSync(join(dir, "a")) || existsSync(join(dir, "b"))).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("--placeholder needs no files and no date: made-up, stable checksums for CI's format checks", () => {
    const dir = mkdtempSync(join(tmpdir(), "pm-ph-"));
    try {
      expect(go(["--version", "0.001.0", "--placeholder", "--out", join(dir, "out")]).code).toBe(0);
      expect(readFileSync(join(dir, "out", "tap", "Casks", "moss.rb"), "utf8")).toContain(`sha256 "${placeholderSha(installersOf("0.001.0", "mac", "moss")[0]!)}"`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
