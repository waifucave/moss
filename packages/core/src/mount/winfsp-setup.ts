// WinFsp (Windows File System Proxy), the driver a Windows computer's live folders are built on (windows-mounts.ts),
// installed by MOSS's own elevated step, `moss-core sandbox setup`. MOSS carries WinFsp's own installer UNMODIFIED, under
// WinFsp's open-source exception: the release's MSI, fetched on CI at package time (scripts/release/build.ts), checked
// against the one pinned version and SHA-256 below, never repacked or re-signed. The person is told whose it is: the
// credit and the repository's link below, in both apps' Settings and in the docs (services/site/content/docs/computers.md).
//
// `ensureWinFsp` is the whole of it, called from one line of `sandbox setup`: WinFsp absent, or older than the pin, is
// installed quietly from the MSI beside the running moss-core (the protected copy, where the first-run step puts it);
// the same or a newer WinFsp, or one whose version can't be read, is left as it is. Nothing here ever fails setup: when
// the install doesn't happen MOSS works as before, and a bot is told what to install (`WINFSP_MISSING`).
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, win32 } from "node:path";
import { WINFSP_MISSING, winfspInstalled } from "./windows-mounts";

/** The one WinFsp MOSS carries: the official release asset, its SHA-256 from the release's own digest. The CI rows'
 *  copy (native/mount/ci/windows/lib.ps1) is held to the same values by a test. */
export const WINFSP_PIN = {
  version: "2.2.26323",
  file: "winfsp-2.2.26323.msi",
  url: "https://github.com/winfsp/winfsp/releases/download/v2.2/winfsp-2.2.26323.msi",
  sha256: "36ce01f9eedbbe6842b7fb4bedc79d7d4f71983e8aceb6877b46a07b331c7e19",
} as const;

/** WinFsp's notice and its repository, as its open-source exception asks them shown. */
export const WINFSP_CREDIT = "WinFsp - Windows File System Proxy, Copyright (C) Bill Zissimopoulos";
export const WINFSP_REPOSITORY = "https://github.com/winfsp/winfsp";

/** The machine's uninstall entries (both registry views), where WinFsp's MSI records the version it installed. */
const UNINSTALL_KEY = "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall";

/** The version of the WinFsp the uninstall entries name (`reg query <key> /s` output), or undefined. */
export function winfspVersionOf(regOut: string): string | undefined {
  for (const block of regOut.split(/\r?\n(?=HKEY_)/)) {
    if (!/^\s+DisplayName\s+REG_SZ\s+WinFsp\b/im.test(block)) continue;
    const v = /^\s+DisplayVersion\s+REG_SZ\s+(\d+(?:\.\d+)*)\s*$/im.exec(block)?.[1];
    if (v !== undefined) return v;
  }
  return undefined;
}

/** Whether dotted version `a` is older than `b` (numeric, part by part; a missing part is 0). */
export function olderThan(a: string, b: string): boolean {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d < 0;
  }
  return false;
}

export type WinFspSetup =
  | { kind: "installed"; version: string; restart: boolean }
  | { kind: "kept"; version: string | undefined }
  | { kind: "not-installed"; why: string };

export interface WinFspSetupDeps {
  run: (argv: readonly string[], timeoutMs?: number) => Promise<{ code: number; out: string }>;
  /** Where the MSI is looked for: beside the running moss-core. */
  dir?: string;
  installed?: () => boolean;
  readFile?: (path: string) => Uint8Array;
  exists?: (path: string) => boolean;
  /** msiexec's log, kept for a failure (optional). */
  logPath?: string;
  /** The pin (tests give their own; the product never does). */
  pin?: { version: string; file: string; sha256: string };
}

/** The sentence `sandbox setup` prints for each outcome. */
export function winfspSetupLine(r: WinFspSetup): string {
  switch (r.kind) {
    case "installed": return `WinFsp ${r.version} installed for live folders${r.restart ? " (Windows asks for a restart to finish)" : ""}; ${WINFSP_CREDIT}, ${WINFSP_REPOSITORY}`;
    case "kept": return `WinFsp ${r.version ?? "(version not read)"} is already installed; left as it is`;
    case "not-installed": return `WinFsp was not installed (${r.why}); live folders stay off until it is (https://winfsp.dev)`;
  }
}

/** What `sandbox status` says of live folders: available once WinFsp is installed (read fresh). */
export function winfspStatus(installed: () => boolean = () => winfspInstalled({ exists: existsSync })): { available: boolean; line: string } {
  return installed()
    ? { available: true, line: "Live folders are available: WinFsp is installed" }
    : { available: false, line: `Live folders aren't available: ${WINFSP_MISSING}` };
}

/** Install the pinned WinFsp when it is absent or older; never throws, never fails setup. */
export async function ensureWinFsp(d: WinFspSetupDeps): Promise<WinFspSetup> {
  const pin = d.pin ?? WINFSP_PIN;
  try {
    // Read fresh each time (`exists` given: past winfspInstalled's 30 s memory).
    const installed = d.installed ?? (() => winfspInstalled({ exists: existsSync }));
    let present = installed();
    let version: string | undefined;
    if (present) {
      for (const view of ["/reg:32", "/reg:64"]) {
        const q = await d.run(["reg", "query", UNINSTALL_KEY, "/s", view], 60_000);
        version = q.code === 0 ? winfspVersionOf(q.out) : undefined;
        if (version !== undefined) break;
      }
      // Present, and not older than the pin (or its version unknown: never risk replacing it): left alone.
      if (version === undefined || !olderThan(version, pin.version)) return { kind: "kept", version };
    }
    const msi = win32.join(d.dir ?? dirname(process.execPath), pin.file);
    if (!(d.exists ?? existsSync)(msi)) return { kind: "not-installed", why: `its installer ${pin.file} isn't beside moss-core` };
    const hash = createHash("sha256").update((d.readFile ?? readFileSync)(msi)).digest("hex");
    if (hash !== pin.sha256) return { kind: "not-installed", why: `${pin.file} is not the pinned installer (SHA-256 ${hash})` };
    const argv = ["msiexec", "/i", msi, "/qn", "/norestart", ...(d.logPath !== undefined ? ["/l*v", d.logPath] : [])];
    const r = await d.run(argv, 10 * 60_000);
    // 3010 and 1641: installed, Windows finishes it at a restart.
    if (r.code !== 0 && r.code !== 3010 && r.code !== 1641) {
      return { kind: "not-installed", why: `msiexec exited ${r.code}${r.code === 1602 ? ", cancelled" : ""}${d.logPath !== undefined ? `; its log: ${d.logPath}` : ""}` };
    }
    present = installed();
    if (!present) return { kind: "not-installed", why: `msiexec exited ${r.code} but WinFsp isn't found afterwards` };
    return { kind: "installed", version: pin.version, restart: r.code !== 0 };
  } catch (e) {
    return { kind: "not-installed", why: e instanceof Error ? e.message : String(e) };
  }
}
