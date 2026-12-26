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
import { outputOf } from "../platform/program-answer";
import { WINFSP_MISSING, winfspInstalled, winfspInstalledAsync } from "./windows-mounts";

export { WINFSP_CREDIT, WINFSP_PIN, WINFSP_REPOSITORY } from "./winfsp-pin";
import { WINFSP_CREDIT, WINFSP_PIN, WINFSP_REPOSITORY } from "./winfsp-pin";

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
  /** The person said no to Windows' prompt (`installWinFspWithPrompt`). */
  | { kind: "declined" }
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
    case "declined": return "WinFsp was not installed (the prompt was declined); live folders stay off until it is (https://winfsp.dev)";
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

export interface WinFspPromptDeps {
  /** Runs a program, handing each output line to `onLine` as it comes; the code and the whole output at its end. */
  runLines: (argv: readonly string[], onLine: (line: string) => void, timeoutMs: number) => Promise<{ code: number; out: string }>;
  dir?: string;
  /** Whether WinFsp is installed, read fresh; may be async (the daemon's reads the registry off the engine's main thread). */
  installed?: () => boolean | Promise<boolean>;
  readFile?: (path: string) => Uint8Array;
  exists?: (path: string) => boolean;
  pin?: { version: string; file: string; sha256: string };
}

/** `'` doubled, for a PowerShell single-quoted string. */
const psq = (v: string): string => `'${v.replace(/'/g, "''")}'`;

/** The PowerShell that runs the installer elevated. msiexec gets ONE argument string (`/i "<msi>" /qn /norestart`) with the
 *  installer's path in double quotes: `Start-Process -ArgumentList` joins separate items with spaces and adds no quotes of its
 *  own, so a path with a space (a user name with one) would reach msiexec in pieces. The whole string is one PowerShell
 *  single-quoted literal (a `'` in the path doubled); a Windows path has no `"` of its own. */
export function winfspPromptScript(msi: string): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    `try { $p = Start-Process -FilePath 'msiexec' -ArgumentList ${psq(`/i "${msi}" /qn /norestart`)} -Verb RunAs -PassThru } catch { Write-Output 'DECLINED'; exit 5 }`,
    "Write-Output 'STARTED'",
    "$p.WaitForExit()",
    "Write-Output ('EXIT:' + $p.ExitCode)",
  ].join("; ");
}

/** The command that runs `winfspPromptScript`: as `-EncodedCommand` (UTF-16LE base64), so no quote in the script depends on how
 *  the command line is split on the way to powershell. */
export function winfspPromptArgv(msi: string): string[] {
  return ["powershell", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(winfspPromptScript(msi), "utf16le").toString("base64")];
}

/** WinFsp installed when the person picks the by-folder mode (Settings), no longer at sandbox setup: the pinned MSI beside the
 *  running moss-core, run elevated through ONE Windows prompt (`Start-Process -Verb RunAs`). `onApproved` is called when the prompt was
 *  answered yes and the installer started (before that the prompt is up). A WinFsp already installed is left alone, whatever its
 *  version; a prompt answered no is `declined`; anything else that stops it is `not-installed` with the reason. Never throws. */
export async function installWinFspWithPrompt(d: WinFspPromptDeps, onApproved: () => void): Promise<WinFspSetup> {
  const pin = d.pin ?? WINFSP_PIN;
  try {
    // Read fresh and off the engine's main thread (the registry through an awaited child process), before and after the installer.
    const installed = d.installed ?? (() => winfspInstalledAsync());
    if (await installed()) return { kind: "kept", version: undefined };
    const msi = win32.join(d.dir ?? dirname(process.execPath), pin.file);
    if (!(d.exists ?? existsSync)(msi)) return { kind: "not-installed", why: `its installer ${pin.file} isn't beside moss-core` };
    const hash = createHash("sha256").update((d.readFile ?? readFileSync)(msi)).digest("hex");
    if (hash !== pin.sha256) return { kind: "not-installed", why: `${pin.file} is not the pinned installer (SHA-256 ${hash})` };
    let declined = false;
    const r = await d.runLines(winfspPromptArgv(msi), (line) => {
      const l = line.trim();
      if (l === "STARTED") onApproved();
      if (l === "DECLINED") declined = true;
    }, 12 * 60_000);
    if (declined) return { kind: "declined" };
    const exit = /EXIT:(-?\d+)/.exec(r.out)?.[1];
    const code = exit === undefined ? r.code : Number(exit);
    if (code !== 0 && code !== 3010 && code !== 1641) return { kind: "not-installed", why: `the installer exited ${code}` };
    if (!(await installed())) return { kind: "not-installed", why: `the installer exited ${code} but WinFsp isn't found afterwards` };
    return { kind: "installed", version: pin.version, restart: code !== 0 };
  } catch (e) {
    return { kind: "not-installed", why: e instanceof Error ? e.message : String(e) };
  }
}

/** `WinFspPromptDeps.runLines` over a real process: its output line by line as it comes, ended at `timeoutMs`. */
export async function runLinesOf(argv: readonly string[], onLine: (line: string) => void, timeoutMs: number): Promise<{ code: number; out: string }> {
  const p = Bun.spawn([...argv], { stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true });
  const timer = setTimeout(() => p.kill(), timeoutMs);
  let out = "";
  let rest = "";
  const dec = new TextDecoder();
  try {
    for await (const chunk of outputOf(p, p.stdout as ReadableStream<Uint8Array>, "the WinFsp installer")) {
      const text = dec.decode(chunk, { stream: true });
      out += text;
      rest += text;
      const lines = rest.split(/\r?\n/);
      rest = lines.pop() ?? "";
      for (const l of lines) onLine(l);
    }
    if (rest !== "") onLine(rest);
    return { code: await p.exited, out };
  } finally {
    clearTimeout(timer);
  }
}
