// The background host on Windows and Linux (the release wave, lane RP; spec §3.1: each app carries the engine AND the host): MOSS carries
// MOSS Code's app as `resources/host/moss-host[.exe]`, laid out by apps/moss/scripts/host-helper.mjs and held by two-apps.ts's
// `hostTreeProblems`. Run on real folders (a stand-in Electron tree), both ways: a good layout, and each way it can be wrong.
import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// @ts-expect-error a plain .mjs, imported for its pure helper
import afterPack, { artifactBuildStarted, artifactBuildCompleted, carryHostTree, CODE_EXECUTABLE, linkHostFiles, HOST_TREE_DIR as LAYOUT_DIR, HOST_TREE_FROM_ENV } from "../../apps/moss/scripts/host-helper.mjs";
import { engineFile } from "./lib";
import { HOST_TREE_DIR, hostExecutableName, hostTreeProblems } from "./two-apps";

/** A stand-in for MOSS Code's unpacked app on `platform`: its executable, Electron's files, its app.asar and the engine and tree. */
function unpackedCode(root: string, platform: "linux" | "win32"): string {
  const dir = join(root, platform === "win32" ? "win-unpacked" : "linux-unpacked");
  mkdirSync(join(dir, "resources", "daemon"), { recursive: true });
  mkdirSync(join(dir, "resources", "plugins", "moss"), { recursive: true });
  mkdirSync(join(dir, "locales"));
  writeFileSync(join(dir, CODE_EXECUTABLE[platform]), "electron");
  chmodSync(join(dir, CODE_EXECUTABLE[platform]), 0o755);
  writeFileSync(join(dir, "chrome-sandbox"), "sandbox");
  writeFileSync(join(dir, "icudtl.dat"), "icu");
  writeFileSync(join(dir, "locales", "en-US.pak"), "pak");
  writeFileSync(join(dir, "resources", "app.asar"), "MOSS Code's main process");
  writeFileSync(join(dir, "resources", "apparmor-profile"), "profile");
  writeFileSync(join(dir, "resources", "daemon", engineFile("linux")), "engine");
  writeFileSync(join(dir, "resources", "plugins", "moss", "moss.json"), "{}");
  return dir;
}

describe("carryHostTree (MOSS's afterPack on Windows and Linux)", () => {
  test("the layout and the checks agree on one folder name, and the env var is the one the build sets", () => {
    expect(LAYOUT_DIR).toBe(HOST_TREE_DIR);
    expect(HOST_TREE_FROM_ENV).toBe("MOSS_HOST_TREE_FROM");
    expect(hostExecutableName("win")).toBe("moss-host.exe");
    expect(hostExecutableName("linux-x64")).toBe("moss-host");
  });

  for (const [platform, os] of [["linux", "linux-x64"], ["win32", "win"]] as const) {
    test(`${platform}: MOSS Code's whole app is carried as the host, without the engine or the tree, and the checks pass`, () => {
      const work = mkdtempSync(join(tmpdir(), "moss-host-tree-"));
      try {
        const code = unpackedCode(work, platform);
        const moss = join(work, "moss-resources");
        mkdirSync(moss);
        const exe = carryHostTree({ resourcesDir: moss, from: code, platform });
        expect(exe).toBe(join(moss, "host", hostExecutableName(os)));
        // Electron's files and the app's own code come with it; the executable is renamed, the original name is gone.
        for (const f of ["icudtl.dat", "locales/en-US.pak", "resources/app.asar", "chrome-sandbox"]) expect(existsSync(join(moss, "host", f)), f).toBe(true);
        expect(existsSync(join(moss, "host", CODE_EXECUTABLE[platform]))).toBe(false);
        // Not copied twice: the engine, the bundled tree and MOSS Code's AppArmor profile are MOSS's own beside it.
        for (const f of ["resources/daemon", "resources/plugins", "resources/apparmor-profile"]) expect(existsSync(join(moss, "host", f)), f).toBe(false);
        if (platform !== "win32") expect(statSync(exe!).mode & 0o111).not.toBe(0);
        expect(hostTreeProblems({ os, codeResources: join(code, "resources"), mossResources: moss })).toEqual([]);
      } finally {
        rmSync(work, { recursive: true, force: true });
      }
    });
  }

  test("Linux: the large files the host shares with MOSS are kept once; a differing, a small and the sandbox's own file stay apart", () => {
    if (process.platform === "win32") return; // no rights to compare there, and only Linux's packages are linked
    const work = mkdtempSync(join(tmpdir(), "moss-host-tree-"));
    try {
      const big = (c: string) => c.repeat(1024 * 1024 + 1);
      const put = (rel: string, text: string, mode = 0o644) => {
        writeFileSync(join(work, rel), text);
        chmodSync(join(work, rel), mode);
      };
      mkdirSync(join(work, "resources", "host", "locales"), { recursive: true });
      mkdirSync(join(work, "locales"));
      put("moss-app", big("a"), 0o755); put("resources/host/moss-host", big("a"), 0o755);
      put("locales/en-US.pak", big("p")); put("resources/host/locales/en-US.pak", big("p"));
      put("icudtl.dat", big("i")); put("resources/host/icudtl.dat", big("j"));
      put("version", "1"); put("resources/host/version", "1");
      put("chrome-sandbox", big("s"), 0o755); put("resources/host/chrome-sandbox", big("s"), 0o755);
      const one = (a: string, b: string) => statSync(join(work, a)).ino === statSync(join(work, "resources", "host", b)).ino;
      expect(linkHostFiles({ appOutDir: work, executable: "moss-app" }).map((f: { path: string }) => f.path).sort()).toEqual(["resources/host/locales/en-US.pak", "resources/host/moss-host"]);
      expect([one("moss-app", "moss-host"), one("locales/en-US.pak", "locales/en-US.pak"), one("icudtl.dat", "icudtl.dat"), one("version", "version"), one("chrome-sandbox", "chrome-sandbox")]).toEqual([true, true, false, false, false]);
      expect(readFileSync(join(work, "resources", "host", "moss-host"), "utf8")).toBe(big("a"));
      expect(statSync(join(work, "resources", "host", "moss-host")).mode & 0o777).toBe(0o755);
      expect(existsSync(join(work, "resources", "host", "moss-host.link"))).toBe(false);
      // A second time there is nothing left to do.
      expect(linkHostFiles({ appOutDir: work, executable: "moss-app" })).toEqual([]);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  test("NSIS carries equal Electron files once, restores only those and leaves the unpacked host working", async () => {
    const work = mkdtempSync(join(tmpdir(), "moss-host-tree-"));
    const previous = process.env[HOST_TREE_FROM_ENV];
    try {
      const code = unpackedCode(work, "win32");
      const appOutDir = join(work, "out", "dist", "win-unpacked"), host = join(appOutDir, "resources", "host");
      mkdirSync(join(appOutDir, "locales"), { recursive: true });
      writeFileSync(join(appOutDir, "locales", "en-US.pak"), "pak");
      writeFileSync(join(appOutDir, "icudtl.dat"), "icu");
      for (const dir of [appOutDir, code]) {
        writeFileSync(join(dir, "libEGL.dll"), "same".repeat(1024));
        writeFileSync(join(dir, "other.dll"), dir === code ? "left" : "here");
        writeFileSync(join(dir, "extra.exe"), "program");
      }
      process.env[HOST_TREE_FROM_ENV] = code;
      await afterPack({ electronPlatformName: "win32", appOutDir, packager: { projectDir: work } });
      const include = join(work, "out", "host-copies.nsh");
      await artifactBuildStarted({ targetPresentableName: "nsis", file: "setup.exe" });
      expect(readFileSync(include, "utf8").trim().split("\n")).toEqual([
        "!define MOSS_HOST_COPY_KB 4",
        'CreateDirectory "$INSTDIR\\resources\\host\\locales"',
        '!insertmacro mossHostCopy "icudtl.dat"', '!insertmacro mossHostCopy "libEGL.dll"', '!insertmacro mossHostCopy "locales\\en-US.pak"',
      ]);
      await artifactBuildCompleted({ file: "setup.exe.blockmap" });
      const same = ["libEGL.dll", "icudtl.dat", "locales/en-US.pak"];
      for (const name of same) expect(existsSync(join(host, name))).toBe(false);
      for (const name of ["other.dll", "extra.exe", "resources/app.asar", "moss-host.exe"]) expect(existsSync(join(host, name))).toBe(true);
      expect(readFileSync(join(host, "other.dll"), "utf8")).toBe("left");
      await artifactBuildCompleted({ file: "setup.exe" });
      expect(existsSync(include)).toBe(false);
      for (const name of same) expect(readFileSync(join(host, name))).toEqual(readFileSync(join(code, name)));
    } finally {
      if (previous === undefined) delete process.env[HOST_TREE_FROM_ENV]; else process.env[HOST_TREE_FROM_ENV] = previous;
      rmSync(work, { recursive: true, force: true });
    }
  });

  test("a folder with no MOSS Code in it carries nothing (the build refuses it by name)", () => {
    const work = mkdtempSync(join(tmpdir(), "moss-host-tree-"));
    try {
      expect(carryHostTree({ resourcesDir: work, from: join(work, "nothing"), platform: "linux" })).toBeUndefined();
      expect(carryHostTree({ resourcesDir: work, from: work, platform: "darwin" })).toBeUndefined();
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });

  test("a symlink in the tree stays a symlink (verbatim), never followed out of it", () => {
    const work = mkdtempSync(join(tmpdir(), "moss-host-tree-"));
    try {
      const code = unpackedCode(work, "linux");
      symlinkSync("/etc/hostname", join(code, "libvk.so"));
      const moss = join(work, "moss-resources");
      mkdirSync(moss);
      carryHostTree({ resourcesDir: moss, from: code, platform: "linux" });
      expect(readFileSync(join(moss, "host", "icudtl.dat"), "utf8")).toBe("icu");
      expect(lstatSync(join(moss, "host", "libvk.so")).isSymbolicLink()).toBe(true);
      expect(readlinkSync(join(moss, "host", "libvk.so"))).toBe("/etc/hostname");
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});

describe("hostTreeProblems: each way MOSS's host can be wrong", () => {
  function good(platform: "linux" | "win32") {
    const work = mkdtempSync(join(tmpdir(), "moss-host-tree-"));
    const code = unpackedCode(work, platform);
    const moss = join(work, "moss-resources");
    mkdirSync(moss);
    carryHostTree({ resourcesDir: moss, from: code, platform });
    return { work, codeResources: join(code, "resources"), mossResources: moss, os: platform === "win32" ? ("win" as const) : ("linux-x64" as const) };
  }

  test("no host at all: a MOSS-only install would have none to start", () => {
    const g = good("linux");
    try {
      rmSync(join(g.mossResources, "host"), { recursive: true });
      expect(hostTreeProblems(g)).toEqual([`MOSS carries no host: ${join(g.mossResources, "host", "moss-host")} is missing (a MOSS-only install would have no host to start)`]);
    } finally { rmSync(g.work, { recursive: true, force: true }); }
  });

  test("a host that runs different code from MOSS Code's own", () => {
    const g = good("win32");
    try {
      writeFileSync(join(g.mossResources, "host", "resources", "app.asar"), "another main process");
      expect(hostTreeProblems(g).join("\n")).toContain("different code from MOSS Code's own");
      rmSync(join(g.mossResources, "host", "resources", "app.asar"));
      expect(hostTreeProblems(g).join("\n")).toContain("holds no resources/app.asar");
    } finally { rmSync(g.work, { recursive: true, force: true }); }
  });

  test("a second copy of the engine or the tree inside the host", () => {
    const g = good("linux");
    try {
      mkdirSync(join(g.mossResources, "host", "resources", "daemon"));
      mkdirSync(join(g.mossResources, "host", "resources", "plugins"));
      expect(hostTreeProblems(g)).toEqual([
        "MOSS's host tree holds its own resources/daemon: the engine and the bundled tree are MOSS's own, never copied twice",
        "MOSS's host tree holds its own resources/plugins: the engine and the bundled tree are MOSS's own, never copied twice",
      ]);
    } finally { rmSync(g.work, { recursive: true, force: true }); }
  });
});
