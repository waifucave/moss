import { describe, expect, test } from "bun:test";
import { importedDlls, runtimeImports } from "./win-imports";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { linkBuildEnv } from "../build-packages";
import { WIN_LAUNCH_BUILD, WIN_LAUNCH_FILE } from "./win-launch";

const repo = join(import.meta.dir, "..", "..");
const read = (rel: string): string => readFileSync(join(repo, rel), "utf8");

/** A minimal PE32+ image whose one section (RVA 0x1000, file offset 0x200) holds the import directory for `names` (and the
 *  delay-load directory for `delayed`). */
function pe(names: string[], delayed: string[] = []): Uint8Array {
  const buf = new Uint8Array(0x200 + 0x400);
  const v = new DataView(buf.buffer);
  v.setUint16(0, 0x5a4d, true); v.setUint32(0x3c, 0x80, true);
  v.setUint32(0x80, 0x4550, true);
  v.setUint16(0x80 + 6, 1, true);          // one section
  v.setUint16(0x80 + 20, 0xf0, true);      // optional header size
  const opt = 0x80 + 24;
  v.setUint16(opt, 0x20b, true);
  const dirs = opt + 112;
  const secAt = opt + 0xf0;
  v.setUint32(secAt + 8, 0x400, true); v.setUint32(secAt + 12, 0x1000, true); v.setUint32(secAt + 16, 0x400, true); v.setUint32(secAt + 20, 0x200, true);
  let strAt = 0x400; // file offset of the names
  const nameRva = (s: string) => { const rva = 0x1000 + (strAt - 0x200); for (let i = 0; i < s.length; i++) buf[strAt++] = s.charCodeAt(i); buf[strAt++] = 0; return rva; };
  v.setUint32(dirs + 1 * 8, 0x1000, true);           // import directory at the section's start
  names.forEach((n, i) => v.setUint32(0x200 + i * 20 + 12, nameRva(n), true));
  v.setUint32(dirs + 13 * 8, 0x1100, true);          // delay-load directory
  delayed.forEach((n, i) => v.setUint32(0x200 + 0x100 + i * 32 + 4, nameRva(n), true));
  return buf;
}

describe("the DLLs a Windows executable imports", () => {
  test("the import table is read by name; a runtime DLL is told apart from Windows' own", () => {
    const dlls = importedDlls(pe(["KERNEL32.dll", "VCRUNTIME140.dll", "api-ms-win-crt-runtime-l1-1-0.dll", "ntdll.dll"]));
    expect(dlls).toEqual(["KERNEL32.dll", "VCRUNTIME140.dll", "api-ms-win-crt-runtime-l1-1-0.dll", "ntdll.dll"]);
    expect(runtimeImports(dlls)).toEqual(["VCRUNTIME140.dll", "api-ms-win-crt-runtime-l1-1-0.dll"]);
    expect(runtimeImports(importedDlls(pe(["KERNEL32.dll", "ntdll.dll", "USER32.dll", "bcryptprimitives.dll", "ws2_32.dll"])))).toEqual([]);
  });
  test("the redistributable's names count and Windows' own look-alikes do not", () => {
    for (const d of ["vcruntime140.dll", "VCRUNTIME140_1.dll", "msvcp140.dll", "MSVCP140_1.dll", "msvcp140d.dll", "msvcr100.dll", "concrt140.dll", "vccorlib140.dll", "ucrtbase.dll", "ucrtbased.dll", "api-ms-win-crt-runtime-l1-1-0.dll"]) expect(runtimeImports([d])).toEqual([d]);
    for (const d of ["msvcp_win.dll", "msvcrt.dll", "api-ms-win-core-synch-l1-2-0.dll", "kernel32.dll", "vcruntime.dll.evil", "msvcp140.dll.x"]) expect(runtimeImports([d])).toEqual([]);
  });
  test("a delay-loaded DLL counts", () => {
    expect(importedDlls(pe(["KERNEL32.dll"], ["MSVCP140.dll"]))).toEqual(["KERNEL32.dll", "MSVCP140.dll"]);
  });
  test("a file that is not a PE image is refused", () => {
    expect(() => importedDlls(new Uint8Array(100))).toThrow("not a PE file");
  });
});

describe("the helpers' build links the C runtime in on Windows", () => {
  test("the Windows flags carry +crt-static after the path remaps; another system's do not", () => {
    const win = linkBuildEnv({ HOME: "C:\\Users\\x" }, "C:\\repo", "win32").CARGO_ENCODED_RUSTFLAGS!.split("\x1f");
    expect(win).toContain("-Ctarget-feature=+crt-static");
    expect(win.some((f) => f.startsWith("--remap-path-prefix="))).toBe(true);
    expect(linkBuildEnv({ HOME: "/h" }, "/repo", "darwin").CARGO_ENCODED_RUSTFLAGS).not.toContain("crt-static");
    expect(linkBuildEnv({ HOME: "/h" }, "/repo", "linux").CARGO_ENCODED_RUSTFLAGS).not.toContain("crt-static");
  });
});

describe("moss-mount.exe is built and checked like the other two helpers", () => {
  test("the release build compiles the mount helper with the static-CRT flags (linkBuildEnv)", () => {
    expect(read("scripts/release/build.ts")).toContain('must("the cross-computer mount helper", MOUNT_BUILD, root, linkBuildEnv(process.env, root));');
  });
  test("moss-mount.exe is in the import check of the release workflow and of ci.yml's installers job", () => {
    for (const f of [".github/workflows/release.yml", ".github/workflows/ci.yml"]) {
      const line = read(f).split("\n").find((l) => l.includes("scripts/release/win-imports.ts"));
      expect(line).toContain('"$d/moss-link.exe" "$d/moss-conpty.exe" "$d/moss-mount.exe"');
    }
  });
});

describe("moss-win-launch.exe (the logon task's window-less launcher)", () => {
  test("the release build compiles it with the static-CRT flags and stages it beside the engine", () => {
    const build = read("scripts/release/build.ts");
    expect(build).toContain('must("the logon task\'s window-less launcher", WIN_LAUNCH_BUILD, root, linkBuildEnv(process.env, root));');
    expect(build).toContain("copyFileSync(join(root, ...WIN_LAUNCH_OUTPUT.split(\"/\")), join(staged, WIN_LAUNCH_FILE));");
    expect(WIN_LAUNCH_BUILD.join(" ")).toBe("cargo build --release --locked --manifest-path native/win-launch/Cargo.toml");
    expect(WIN_LAUNCH_FILE).toBe("moss-win-launch.exe");
  });
  test("both apps' packages carry it, and the signed-release check lists it", () => {
    for (const f of ["apps/desktop/electron-builder.yml", "apps/moss/electron-builder.yml"]) expect(read(f)).toContain("      - moss-win-launch.exe\n");
    expect(read("scripts/release/build.ts")).toContain("[WIN_LAUNCH_FILE, join(unpacked");
  });
  test("it is in the import check of both workflows, and is a window-less (GUI-subsystem) program", () => {
    for (const f of [".github/workflows/release.yml", ".github/workflows/ci.yml"]) expect(read(f)).toContain('"$d/moss-win-launch.exe"');
    expect(read("native/win-launch/src/main.rs")).toContain('#![windows_subsystem = "windows"]');
    expect(read("native/win-launch/src/win.rs")).toMatch(/CREATE_NO_WINDOW[\s\S]*JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE|JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE[\s\S]*CREATE_NO_WINDOW/);
  });
});
