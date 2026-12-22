// The DLLs a Windows executable imports (its PE import table), and the ones a package must not depend on: the Visual C++
// runtime and the universal CRT are not part of every Windows computer, and MOSS ships no Microsoft redistributable, so the four
// native helpers (moss-link.exe, moss-conpty.exe, moss-mount.exe, moss-win-launch.exe) are linked with the C runtime in (`+crt-static`, scripts/build-packages.ts's
// `linkBuildEnv`) and import only what Windows itself carries. `bun scripts/release/win-imports.ts <exe>...` prints each file's
// imports and exits 1 when one names a runtime DLL.
import { readFileSync } from "node:fs";

/** A DLL that is not on every Windows computer (the C++ runtime, the C runtime and its API-set forwarders), by the redistributable's own
 *  names: a version number follows the family name (`vcruntime140.dll`, `msvcp140_1.dll`, `msvcr100.dll`), so Windows' own `msvcp_win.dll` is not one. */
export const RUNTIME_DLL = /^(?:(?:vcruntime|msvcp|concrt|vccorlib|msvcr)\d+(?:_\d+)?d?\.dll|ucrtbased?\.dll|api-ms-win-crt-.*)$/i;

/** The names of the DLLs a PE file imports (normal and delay-loaded). Throws on a file that is not a PE image. */
export function importedDlls(buf: Uint8Array): string[] {
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (buf.length < 0x40 || v.getUint16(0, true) !== 0x5a4d) throw new Error("not a PE file (no MZ header)");
  const pe = v.getUint32(0x3c, true);
  if (pe + 24 > buf.length || v.getUint32(pe, true) !== 0x4550) throw new Error("not a PE file (no PE signature)");
  const sections = v.getUint16(pe + 6, true);
  const optSize = v.getUint16(pe + 20, true);
  const opt = pe + 24;
  const magic = v.getUint16(opt, true);
  const dirs = opt + (magic === 0x20b ? 112 : 96);
  const table = (index: number): number => (dirs + index * 8 + 8 <= buf.length ? v.getUint32(dirs + index * 8, true) : 0);
  const secs: { va: number; size: number; raw: number }[] = [];
  for (let i = 0; i < sections; i++) {
    const at = opt + optSize + i * 40;
    secs.push({ size: Math.max(v.getUint32(at + 8, true), v.getUint32(at + 16, true)), va: v.getUint32(at + 12, true), raw: v.getUint32(at + 20, true) });
  }
  const offset = (rva: number): number => {
    const s = secs.find((x) => rva >= x.va && rva < x.va + x.size);
    if (s === undefined) throw new Error(`rva 0x${rva.toString(16)} is in no section`);
    return s.raw + (rva - s.va);
  };
  const cstr = (at: number): string => { let e = at; while (e < buf.length && buf[e] !== 0) e++; return new TextDecoder().decode(buf.subarray(at, e)); };
  const out: string[] = [];
  // Import directory (entry 1): 20-byte descriptors, name RVA at +12, ended by an all-zero one.
  const imports = table(1);
  if (imports !== 0) for (let at = offset(imports); at + 20 <= buf.length && v.getUint32(at + 12, true) !== 0; at += 20) out.push(cstr(offset(v.getUint32(at + 12, true))));
  // Delay-load directory (entry 13): 32-byte descriptors, name RVA at +4.
  const delay = table(13);
  if (delay !== 0) for (let at = offset(delay); at + 32 <= buf.length && v.getUint32(at + 4, true) !== 0; at += 32) out.push(cstr(offset(v.getUint32(at + 4, true))));
  return out;
}

export const runtimeImports = (dlls: readonly string[]): string[] => dlls.filter((d) => RUNTIME_DLL.test(d));

if (import.meta.main) {
  const files = process.argv.slice(2);
  if (files.length === 0) { console.error("usage: bun scripts/release/win-imports.ts <exe>..."); process.exit(2); }
  let bad = 0;
  for (const f of files) {
    const dlls = importedDlls(readFileSync(f));
    const runtime = runtimeImports(dlls);
    console.log(`win-imports: ${f}: ${dlls.length} imported DLL(s): ${[...new Set(dlls.map((d) => d.toLowerCase()))].sort().join(", ")}; runtime DLLs: ${runtime.length === 0 ? "none" : runtime.join(", ")}`);
    if (runtime.length > 0) bad++;
  }
  if (bad > 0) { console.error(`win-imports: ${bad} file(s) import a runtime DLL that is not on every Windows computer`); process.exit(1); }
}
