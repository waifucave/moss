// Windows: the engine copy an app places under the home carries what the engine looks for BESIDE ITSELF. The sandbox's launcher
// (`srtWinPath`, the first run's source folder), the mount helper (`windowsHelperPath`) and WinFsp's installer are all found next
// to the running `moss-core.exe`; the apps always start the engine from `<home>\bin\daemon\`, so the copy must hold them.
// Runs only on Windows. Stand-in bytes: the row is about which files are placed and where they are found.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runEngineInstall } from "../../../src/update/engine-install-command";
import { engineBinaryPath } from "../../../src/update/engine-copy";
import { srtWinPath } from "../../../src/fence/windows-launcher";
import { OPTIONAL_COPY } from "../../../src/fence/win-first-run";
import { windowsHelperPath } from "../../../src/mount/windows-mounts";
import { WINFSP_PIN } from "../../../src/mount/winfsp-pin";

const root = mkdtempSync(join(tmpdir(), "moss-l13-home-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe.skipIf(process.platform !== "win32")("the home's engine copy on Windows carries the files the engine looks for beside itself", () => {
  test("srt-win.exe, moss-mount.exe and the pinned WinFsp installer are placed, and found from the home copy's moss-core.exe", async () => {
    const bundle = join(root, "app");
    const daemon = join(bundle, "resources", "daemon");
    mkdirSync(daemon, { recursive: true });
    const names = ["moss-core.exe", "moss-link.exe", "moss-plugin-bun.exe", "moss-conpty.exe", "srt-win.exe", "moss-mount.exe", WINFSP_PIN.file];
    for (const n of names) writeFileSync(join(daemon, n), `${n} release-bytes\n`);
    const home = join(root, "home");
    const out: string[] = [], err: string[] = [];
    const code = await runEngineInstall(["--app", bundle, "--build", "1"], {
      home, execPath: join(daemon, "moss-core.exe"), release: "1.0.0", platform: "win32", engineRunning: async () => false,
      verify: () => {}, out: (l) => out.push(l), err: (l) => err.push(l),
    });
    expect({ code, err }).toEqual({ code: 0, err: [] });

    const placed = engineBinaryPath(home, "win32");
    const folder = join(home, "bin", "daemon");
    // What the engine, started from the home copy, computes for itself.
    const found = {
      launcher: srtWinPath(placed, {}),
      helper: windowsHelperPath(placed),
      firstRunInstaller: readdirSync(folder).find((f) => OPTIONAL_COPY.test(f)),
    };
    const missing = [found.launcher, found.helper, join(folder, found.firstRunInstaller ?? WINFSP_PIN.file)].filter((p) => !existsSync(p));
    console.log(`[parity] home copy ${folder}: files=${readdirSync(folder).sort().join(",")} missing=${missing.length === 0 ? "none" : missing.join(",")}`);
    expect(missing).toEqual([]);
    expect(readFileSync(found.launcher, "utf8")).toBe("srt-win.exe release-bytes\n");
    expect(readFileSync(found.helper, "utf8")).toBe("moss-mount.exe release-bytes\n");
    expect(found.firstRunInstaller).toBe(WINFSP_PIN.file);
    expect(readFileSync(join(folder, WINFSP_PIN.file), "utf8")).toBe(`${WINFSP_PIN.file} release-bytes\n`);
  });

  test("a bundle without them (a dev or quick build) is still a whole engine", async () => {
    const bundle = join(root, "app-lean");
    const daemon = join(bundle, "resources", "daemon");
    mkdirSync(daemon, { recursive: true });
    for (const n of ["moss-core.exe", "moss-link.exe", "moss-plugin-bun.exe"]) writeFileSync(join(daemon, n), `${n}\n`);
    const home = join(root, "home-lean");
    const err: string[] = [];
    const code = await runEngineInstall(["--app", bundle, "--build", "1"], { home, execPath: join(daemon, "moss-core.exe"), release: "1.0.0", platform: "win32", engineRunning: async () => false, verify: () => {}, out: () => {}, err: (l) => err.push(l) });
    console.log(`[parity] lean bundle: exit=${code} files=${readdirSync(join(home, "bin", "daemon")).sort().join(",")}`);
    expect({ code, err }).toEqual({ code: 0, err: [] });
  });
});
