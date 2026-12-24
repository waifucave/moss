// The Windows launcher's pin (lane C, C-M2 part 2; the controller's ruling, agreed with lane M's installer #207).
//
// `srt-win.exe` is pinned by its **PE Authenticode digest**, not its file SHA-256: signing attaches a signature and
// a timestamp that differs on every signing, and both sit outside the digest. The digest is SHA-256 over the file in
// file order, leaving out three things a signature changes:
//   1. the optional header's `CheckSum` (4 bytes);
//   2. the certificate table's entry in the data directory (8 bytes, index 4);
//   3. the attached certificate table itself.
// It is the digest `signtool sign` signs over (for a file whose sections follow its headers in order, as a linker
// writes them), so it is the same before and after signing. The reference definition is lane M's
// `authenticodeDigest` in `scripts/release/srt-win.ts`; this is that function, in core, where the launch checks it.
//
// Lane M's CI builds both architectures from sandbox-runtime `v0.0.81` (commit `c40cf14…`, plus
// lane C's per-principal patch) with a static CRT and posts their digests: the pins below are lane M's
// CI digests (#207 910b7711e, both build pairs byte-identical, no dynamic CRT).
// Every launch checks the digest and fails closed with exit 3 on a mismatch; once Windows signing exists, the launch
// also checks that the signature is MOSS's (a native check, still to be built).
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { win32 } from "node:path";

/** The architectures lane M builds. */
export type SrtWinArch = "x64" | "arm64";

/**
 * The pinned launcher digests, one per architecture. Shape is load-bearing: lane M's build check parses this exact
 * constant (`parsePins` in `scripts/release/srt-win.ts`), so keep it a frozen object literal with `x64` and `arm64`.
 * Both are CI digests of the patched static-CRT build with patches 0001-0007 and 0009-0014 (per-principal records, Addendum 13;
 * session 0's named objects; the network-open principal; the delete-child deny on a denied target's parent alone; a cwd seclogon refused on a local drive is cwd_unusable, not a mapped drive;
 * no placeholder folders in the person's profile; a DELETE deny on the folders above a denied target; a launch checked against its own account's loopback mode; a held file replaced at its path takes the deny of its path; a stdin kept open reaches the command), re-measured on 2026-12-24 (patch 0014, run 51621202461) by the windows-fence workflow (`scripts/ci/windows-fence/build-launcher.ps1`): x64 on
 * windows-latest (Server 2025 26100), arm64 built natively on GitHub's `windows-11-arm` (Rust 1.98.1
 * aarch64-pc-windows-msvc). /BREPRO makes a build repeatable only on one toolchain: a release must ship the launcher
 * built on the toolchain that measured its pin (an arm64 launcher cross-built on x64 will not match this pin).
 */
export const SRT_WIN_PINS = Object.freeze({
  x64: "837b3375cd1d665cf84c8e2ff2cab848b47fe7c7084ad3d189570e86a375307c",
  arm64: "a6a47e937fda18e29fb047a8380bbcada988cf513b453d17228af58a18939038",
});

/** The running process's launcher architecture. Windows on ARM reports `arm64`; everything else `x64`. */
export function srtWinArch(arch: string = process.arch): SrtWinArch {
  return arch === "arm64" ? "arm64" : "x64";
}

/** Where the launcher lives: beside the running `moss-core` binary (lane M's installer puts it there), or
 *  `MOSS_SRT_WIN` in dev and tests. */
export function srtWinPath(execPath: string = process.execPath, env: NodeJS.ProcessEnv = process.env): string {
  const override = env.MOSS_SRT_WIN;
  if (override) return override;
  // Always a Windows path, whatever OS renders it (tests on macOS included).
  return win32.join(win32.dirname(execPath), "srt-win.exe");
}

/**
 * A PE file's Authenticode digest, SHA-256, in hex: the whole file but the three things a signature changes, read in
 * file order. Throws on a file that isn't a PE image. (Lane M's `scripts/release/srt-win.ts` has the same function;
 * this copy is what the launch checks, so core never has to trust the release script.)
 */
export function authenticodeDigest(bytes: Uint8Array): string {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fail = (why: string): never => { throw new Error(`not a PE image: ${why}`); };
  if (bytes.length < 0x40 || view.getUint16(0, true) !== 0x5a4d) fail("no MZ header");
  const pe = view.getUint32(0x3c, true);
  if (pe + 24 > bytes.length || view.getUint32(pe, true) !== 0x00004550) fail("no PE signature");
  const optional = pe + 24;
  const magic = view.getUint16(optional, true);
  if (magic !== 0x10b && magic !== 0x20b) fail(`optional header magic 0x${magic.toString(16)}`);
  const checksum = optional + 64;
  const directories = optional + (magic === 0x20b ? 112 : 96);
  const count = view.getUint32(optional + (magic === 0x20b ? 0x6c : 0x5c), true);
  if (count < 5) fail("no certificate table entry");
  const certEntry = directories + 4 * 8;
  if (certEntry + 8 > bytes.length) fail("truncated data directories");
  const certOffset = view.getUint32(certEntry, true);
  const certSize = view.getUint32(certEntry + 4, true);
  if (certSize !== 0 && (certOffset < certEntry + 8 || certOffset + certSize > bytes.length)) fail("the certificate table is outside the file");
  const hash = createHash("sha256");
  hash.update(bytes.subarray(0, checksum));
  hash.update(bytes.subarray(checksum + 4, certEntry));
  if (certSize === 0) hash.update(bytes.subarray(certEntry + 8));
  else {
    hash.update(bytes.subarray(certEntry + 8, certOffset));
    hash.update(bytes.subarray(certOffset + certSize));
  }
  return hash.digest("hex");
}

/** Validate the certificate table per Addendum 4: it must start after the headers and after the last section's
 *  raw data, end at EOF, and have 8-byte aligned zero padding before it. Throws if invalid. */
export function validateCertificateTable(bytes: Uint8Array): void {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fail = (why: string): never => { throw new Error(`certificate table validation failed: ${why}`); };
  if (bytes.length < 0x40 || view.getUint16(0, true) !== 0x5a4d) fail("no MZ header");
  const pe = view.getUint32(0x3c, true);
  if (pe + 24 > bytes.length || view.getUint32(pe, true) !== 0x00004550) fail("no PE signature");
  const optional = pe + 24;
  const magic = view.getUint16(optional, true);
  if (magic !== 0x10b && magic !== 0x20b) fail(`optional header magic 0x${magic.toString(16)}`);
  const checksum = optional + 64;
  const directories = optional + (magic === 0x20b ? 112 : 96);
  const count = view.getUint32(optional + (magic === 0x20b ? 0x6c : 0x5c), true);
  if (count < 5) return; // no certificate table entry: nothing to validate
  const certEntry = directories + 4 * 8;
  if (certEntry + 8 > bytes.length) fail("truncated data directories");
  const certOffset = view.getUint32(certEntry, true);
  const certSize = view.getUint32(certEntry + 4, true);
  if (certSize === 0) return; // no certificate table: nothing to validate

  // 1. Certificate table must start after the end of the headers.
  // The headers end at `certEntry + 8` (the end of the data directories).
  if (certOffset < certEntry + 8) fail("starts before the end of the headers");

  // 2. Certificate table must start after the end of the last section's raw data.
  // Find the last section's end (PointerToRawData + SizeOfRawData).
  const numSections = view.getUint16(pe + 6, true);
  const sectionTable = pe + 24 + view.getUint16(pe + 20, true); // after optional header
  let lastSectionEnd = 0;
  for (let i = 0; i < numSections; i++) {
    const ptr = sectionTable + i * 40;
    const pointerToRawData = view.getUint32(ptr + 20, true);
    const sizeOfRawData = view.getUint32(ptr + 16, true);
    const sectionEnd = pointerToRawData + sizeOfRawData;
    if (sectionEnd > lastSectionEnd) lastSectionEnd = sectionEnd;
  }
  if (certOffset < lastSectionEnd) fail("starts before the end of the last section's raw data");

  // 3. Certificate table must end exactly at the end of the file.
  if (certOffset + certSize !== bytes.length) fail("doesn't end exactly at the end of the file");

  // 4. Padding before the certificate table must be 8-byte aligned and zero.
  // The padding is the gap between the end of the last section (or headers if no sections)
  // and the certificate table offset. It must be a multiple of 8 and all zeros.
  const paddingStart = Math.max(lastSectionEnd, certEntry + 8);
  const paddingEnd = certOffset;
  if (paddingEnd > paddingStart) {
    if ((paddingEnd - paddingStart) % 8 !== 0) fail("non-8-byte-aligned padding before the certificate table");
    for (let i = paddingStart; i < paddingEnd; i++) {
      if (bytes[i] !== 0) fail("non-zero padding before the certificate table");
    }
  }
}

/** What the launch needs to know about the launcher: present, and the digest of what is there. */
export interface LauncherDigest {
  readonly present: boolean;
  readonly digest: string | null;
}

/** The launcher's Authenticode digest; `{ present: false }` when it is missing or isn't a PE image, or when
 *  the certificate table fails validation (Addendum 4). */
export function launcherDigest(path: string): LauncherDigest {
  try {
    if (!existsSync(path)) return { present: false, digest: null };
    const bytes = readFileSync(path);
    validateCertificateTable(bytes);
    return { present: true, digest: authenticodeDigest(bytes) };
  } catch {
    // A file that isn't a PE image, or whose certificate table is invalid, is not the launcher:
    // fail closed, never "present with no digest".
    return { present: false, digest: null };
  }
}

/** `launcherDigest` with the file read off the event loop (the runtime's work pool): the launcher is several MB, and on a
 *  busy machine its read can take seconds (a scan of the file as it is opened). The same answer for the same file. */
export async function launcherDigestLater(path: string): Promise<LauncherDigest> {
  let bytes: Buffer;
  try { bytes = await readFile(path); } catch { return { present: false, digest: null }; }
  try {
    validateCertificateTable(bytes);
    return { present: true, digest: authenticodeDigest(bytes) };
  } catch {
    return { present: false, digest: null };
  }
}

/** Whether `path` is the launcher pinned for `arch`. `true` only on an exact digest match. */
export function launcherPinned(path: string, arch: SrtWinArch = srtWinArch(), pins: Readonly<Record<SrtWinArch, string>> = SRT_WIN_PINS): boolean {
  const { present, digest } = launcherDigest(path);
  return present && digest !== null && digest === pins[arch];
}

/** Why the launcher can't be used, or null when it is the pinned one. Exit 3 is the launch's fail-closed code. */
export function launcherProblem(path: string, arch: SrtWinArch = srtWinArch(), pins: Readonly<Record<SrtWinArch, string>> = SRT_WIN_PINS): string | null {
  return problemOf(launcherDigest(path), arch, pins);
}

/** `launcherProblem` with the file read off the event loop (`launcherDigestLater`). */
export async function launcherProblemLater(path: string, arch: SrtWinArch = srtWinArch(), pins: Readonly<Record<SrtWinArch, string>> = SRT_WIN_PINS): Promise<string | null> {
  return problemOf(await launcherDigestLater(path), arch, pins);
}

function problemOf({ present, digest }: LauncherDigest, arch: SrtWinArch, pins: Readonly<Record<SrtWinArch, string>>): string | null {
  if (!present) return "the launcher isn't installed";
  const pin = pins[arch];
  if (pin === undefined) return `no launcher is pinned for ${arch}`;
  if (digest !== pin) return `the launcher's digest is ${digest ?? "unreadable"}, not the pinned ${pin} for ${arch}`;
  return null;
}
