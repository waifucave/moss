// Tests use throwaway default homes: drawing a real fence and a bot's sandbox settings, with a temp home of the test's own,
// reaches nothing in the real home's app folders (`.moss*`, `.claude*`, the homes of the installs MOSS was renamed from), checked by the preload's
// file-system guard (../real-home-fs-guard.ts). And the guard itself: what it refuses, and that a refusal is recorded.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MossFence } from "../../src/fence/fence";
import { botSandboxSettings } from "../../src/fence/sandbox-settings";
import { deniedMossHomes, mountHomeDenies } from "../../src/fence/mount-homes";
import { LEGACY_HOME_DIR } from "../../src/legacy-names";
import { OTHER_INSTALL_HOMES } from "../../src/other-installs";
import { guardedHomes, guardHomes, RealHomeRefused, refusedClass, takeRefusals } from "../real-home-fs-guard";

const guardOn = process.env.MOSS_TEST_REAL_HOME_GUARD !== "off";

describe("the preload's file-system guard", () => {
  test("refuses each app folder class directly under a guarded home, in any case, and nothing deeper or beside", () => {
    if (!guardOn || process.platform === "win32") return;
    const fake = realpathSync(mkdtempSync(join(tmpdir(), "guard-fake-home-")));
    const saved = guardedHomes();
    try {
      guardHomes([...saved, fake]);
      expect(refusedClass(join(fake, ".moss"))).toBe(".moss");
      expect(refusedClass(join(fake, ".moss-dev", "scratch"))).toBe(".moss");
      // Each renamed-from install's home and its dev home, by the plain name (the legacy rollback homes are not a class).
      for (const { dir } of OTHER_INSTALL_HOMES) {
        expect([dir, refusedClass(join(fake, dir))]).toEqual([dir, dir.startsWith(LEGACY_HOME_DIR) ? undefined : dir.replace(/-dev$/, "")]);
      }
      expect(refusedClass(join(fake, ".claude.json"))).toBe(".claude");
      expect(refusedClass(join(fake, "x", "..", ".claude"))).toBe(".claude");
      expect(refusedClass(new URL(`file://${join(fake, ".moss")}`))).toBe(".moss");
      if (process.platform === "darwin") expect(refusedClass(join(fake, ".MOSS"))).toBe(".moss");
      expect(refusedClass(join(fake, "work", ".moss"))).toBeUndefined();
      expect(refusedClass(join(fake, "moss"))).toBeUndefined();
      expect(refusedClass(fake)).toBeUndefined();
      expect(refusedClass(3)).toBeUndefined();
    } finally {
      guardHomes(saved);
      rmSync(fake, { recursive: true, force: true });
    }
  });

  test("a refused call throws its own error before the disk is asked, and is recorded, whichever way it is called", async () => {
    if (!guardOn || process.platform === "win32") return;
    const fake = realpathSync(mkdtempSync(join(tmpdir(), "guard-fake-home-")));
    const saved = guardedHomes();
    try {
      mkdirSync(join(fake, ".moss"));
      guardHomes([...saved, fake]);
      expect(() => statSync(join(fake, ".moss"))).toThrow(RealHomeRefused);
      expect(() => realpathSync.native(join(fake, ".moss"))).toThrow(RealHomeRefused);
      expect(() => require("node:fs").lstatSync(join(fake, ".moss"))).toThrow(RealHomeRefused);
      await expect(stat(join(fake, ".moss"))).rejects.toBeInstanceOf(RealHomeRefused);
      expect(() => Bun.file(join(fake, ".moss", "x"))).toThrow(RealHomeRefused);
      // A caller that swallows the error still leaves the record (what fails the test in the preload's afterEach).
      try { realpathSync(join(fake, ".moss")); } catch { /* swallowed */ }
      const r = takeRefusals();
      expect(r.map((x) => x.call)).toEqual(["statSync", "realpathSync.native", "lstatSync", "promises.stat", "Bun.file", "realpathSync"]);
      expect(r.every((x) => x.cls === ".moss")).toBe(true);
      expect(r.some((x) => x.frame.includes(fake))).toBe(false);
      // The folder outside a guarded home's app folders is reached as ever.
      expect(statSync(fake).isDirectory()).toBe(true);
    } finally {
      takeRefusals();
      guardHomes(saved);
      rmSync(fake, { recursive: true, force: true });
    }
  });
});

describe("tests use throwaway default homes", () => {
  test("a real fence and a bot's sandbox settings, drawn for a temp home, reach nothing in the real home's app folders", () => {
    if (process.platform === "win32") return;
    const home = realpathSync(mkdtempSync(join(tmpdir(), "default-homes-throwaway-")));
    try {
      const moss = join(home, ".moss");
      mkdirSync(join(moss, "scratch", "luna"), { recursive: true });
      takeRefusals();
      for (const os of ["macos", "linux"] as const) {
        const fence = new MossFence({ os, home, mossHome: moss, temp: join(home, "tmp") });
        for (const ctx of [{ sessionId: "s1", memoryOf: "luna" }, { sessionId: "s2" }, { pluginId: "acme.tool" }] as const) {
          const policy = fence.policy(ctx as never);
          for (const level of ["automatic", "accept-edits", undefined] as const) {
            botSandboxSettings(policy, { mossHome: moss, userHome: home, level, list: () => [], os });
          }
        }
        mountHomeDenies(moss, os);
      }
      expect(takeRefusals()).toEqual([]);
      // And no default home the profiles deny is spelt in the home this process started with.
      for (const start of guardedHomes()) {
        for (const h of deniedMossHomes(moss)) expect((process.platform === "darwin" ? h.toLowerCase() : h).startsWith(`${start}/.moss`)).toBe(false);
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
