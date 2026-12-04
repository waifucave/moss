// WinFsp's installer at package time (scripts/release/winfsp-msi.ts): fetched on CI only, staged only when it is the pinned
// file, and checked again in the packaged daemon folder. No network: the fetch is a stand-in.
import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stageWinFspMsi, windowsMountFileProblems } from "./winfsp-msi";
import { WINFSP_PIN } from "../../packages/core/src/mount/winfsp-pin";

const BYTES = new TextEncoder().encode("a stand-in for WinFsp's installer");
const PIN = { version: "2.2.26323", file: "winfsp-2.2.26323.msi", url: "https://example.invalid/winfsp.msi", sha256: createHash("sha256").update(BYTES).digest("hex") };
const CI = { GITHUB_ACTIONS: "true" };
const answer = (b: Uint8Array, status = 200) => async () => new Response(new Blob([new Uint8Array(b)]), { status });

const dirs: string[] = [];
const dir = () => { const d = mkdtempSync(join(tmpdir(), "winfsp-msi-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe("WinFsp's installer in the Windows packages", () => {
  test("the pinned file is staged under its own name, byte for byte", async () => {
    const d = dir();
    const path = await stageWinFspMsi(d, { env: CI, fetch: answer(BYTES), pin: PIN });
    expect(path).toBe(join(d, PIN.file));
    expect(new Uint8Array(readFileSync(path))).toEqual(BYTES);
  });

  test("a checksum mismatch fails the package step, and nothing is staged", async () => {
    const d = dir();
    await expect(stageWinFspMsi(d, { env: CI, fetch: answer(new TextEncoder().encode("another file")), pin: PIN })).rejects.toThrow("is not the pinned one");
    expect(windowsMountFileProblems(d, PIN).some((p) => p.includes(`${PIN.file} is missing`))).toBe(true);
  });

  test("never fetched off CI, and a failed fetch fails the step", async () => {
    let fetched = false;
    await expect(stageWinFspMsi(dir(), { env: {}, fetch: async () => { fetched = true; return new Response("x"); }, pin: PIN })).rejects.toThrow("fetched on CI only");
    expect(fetched).toBe(false);
    await expect(stageWinFspMsi(dir(), { env: CI, fetch: answer(BYTES, 404), pin: PIN })).rejects.toThrow("HTTP 404");
  });

  test("the packaged daemon folder: the helper and the unmodified installer beside the engine", () => {
    const d = dir();
    expect(windowsMountFileProblems(d, PIN)).toHaveLength(2);
    writeFileSync(join(d, "moss-mount.exe"), "helper");
    writeFileSync(join(d, PIN.file), BYTES);
    expect(windowsMountFileProblems(d, PIN)).toEqual([]);
    writeFileSync(join(d, PIN.file), new TextEncoder().encode("re-signed"));
    expect(windowsMountFileProblems(d, PIN)).toEqual([`${PIN.file} in ${d} is not the pinned installer, byte for byte`]);
  });

  test("both apps pack the helper and the pinned installer from the daemon stage", () => {
    for (const app of ["desktop", "moss"]) {
      const yml = readFileSync(join(import.meta.dir, "..", "..", "apps", app, "electron-builder.yml"), "utf8");
      expect(yml).toContain("      - moss-mount.exe\n");
      expect(yml).toContain(`      - ${WINFSP_PIN.file}\n`);
    }
  });
});
