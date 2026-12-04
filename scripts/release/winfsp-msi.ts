// WinFsp's own installer in the Windows packages (packages/core/src/mount/winfsp-pin.ts; `sandbox setup` installs it):
// fetched at package time on CI only, from WinFsp's own release, and checked against the one pinned SHA-256 before it is
// staged beside moss-core; a different file fails the build. Never modified, repacked or re-signed: the packaged copy is
// checked again in each unpacked app (`windowsMountFileProblems`), beside the mount helper it serves.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { WINFSP_PIN } from "../../packages/core/src/mount/winfsp-pin";

export type Pin = { version: string; file: string; url: string; sha256: string };

const sha256 = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");

/** Fetch the pinned MSI and stage it in `dir` under its own name; throws on a runner that isn't CI, a failed fetch or a
 *  file that isn't the pinned one. Returns the staged path. */
export async function stageWinFspMsi(dir: string, o: { env?: Record<string, string | undefined>; fetch?: (url: string) => Promise<Response>; pin?: Pin } = {}): Promise<string> {
  const pin = o.pin ?? WINFSP_PIN;
  const env = o.env ?? process.env;
  if (env.GITHUB_ACTIONS !== "true") throw new Error(`WinFsp's installer (${pin.file}) is fetched on CI only: a Windows package is built there`);
  const res = await (o.fetch ?? fetch)(pin.url);
  if (!res.ok) throw new Error(`WinFsp's installer could not be fetched from ${pin.url} (HTTP ${res.status})`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const got = sha256(bytes);
  if (got !== pin.sha256) throw new Error(`WinFsp's installer from ${pin.url} is not the pinned one (SHA-256 ${got}, pinned ${pin.sha256})`);
  const path = join(dir, pin.file);
  writeFileSync(path, bytes);
  return path;
}

/** What is wrong with a packaged daemon folder's mount files: the helper beside moss-core, and WinFsp's installer there
 *  byte for byte as pinned. */
export function windowsMountFileProblems(daemonDir: string, pin: Pin = WINFSP_PIN): string[] {
  const problems: string[] = [];
  if (!existsSync(join(daemonDir, "moss-mount.exe"))) problems.push(`moss-mount.exe is missing from ${daemonDir} (no live folders of other computers)`);
  const msi = join(daemonDir, pin.file);
  if (!existsSync(msi)) problems.push(`${pin.file} is missing from ${daemonDir} (sandbox setup can't install WinFsp)`);
  else if (sha256(readFileSync(msi)) !== pin.sha256) problems.push(`${pin.file} in ${daemonDir} is not the pinned installer, byte for byte`);
  return problems;
}
