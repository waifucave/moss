// NuGet's user config on macOS and Linux: read-denied only when it holds a credential (`SecretPlace.when`,
// "nuget-credentials"). The check reads the file, so it lives here with the fence, not in the contract, and registers
// itself with the contract's secret places when loaded (the modules that apply them load it: sandbox-settings.ts,
// secret-reads.ts, agents/sandbox/writers.ts). Unregistered, the contract fails closed (the file counts as holding one).
import { lstatSync, readFileSync } from "node:fs";
import { registerSecretCondition } from "../contracts/fence";

/** Whether a NuGet user config holds a credential (the coordinator's ruling, macOS and Linux, where the .NET SDK writes
 *  one with none in it at first run, and a flat deny would break every `dotnet restore`), by its RAW text,
 *  case-insensitively, no XML parsing (the security reviewer's refinement): `packageSourceCredentials`, `apikeys`,
 *  `ClearTextPassword`, `http_proxy.password`, or a `://` with an `@` before the next `/` (a feed's URL carrying a user
 *  and password). Fails closed: a file the engine can't read, that isn't a plain file, or is over 1 MB counts as holding
 *  one. No file: none. Read again only when its stamp (size, change time, file id) changed. */
const nugetSeen = new Map<string, { stamp: string; holds: boolean }>();
export function nugetConfigHoldsCredentials(path: string): boolean {
  let stamp: string;
  let size: number;
  try {
    const st = lstatSync(path);
    if (!st.isFile()) return true;
    size = st.size;
    stamp = `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
  } catch (e) { nugetSeen.delete(path); return (e as NodeJS.ErrnoException).code !== "ENOENT"; }
  if (size > 1_000_000) return true;
  const seen = nugetSeen.get(path);
  if (seen?.stamp === stamp) return seen.holds;
  let raw: Buffer;
  try { raw = readFileSync(path); } catch { return true; }
  // Fails closed on a text the raw check can't read (the security reviewer's should-fix 5): a NUL byte, or a UTF-16 or
  // UTF-32 byte-order mark (XmlReader reads those); a UTF-8 one is fine.
  const bom = (...b: number[]) => b.every((x, i) => raw[i] === x);
  const unreadable = raw.includes(0) || bom(0xff, 0xfe) || bom(0xfe, 0xff) || bom(0x00, 0x00, 0xfe, 0xff);
  const text = raw.toString("utf8");
  const holds = unreadable || /packageSourceCredentials|apikeys|ClearTextPassword|http_proxy\.password|:\/\/[^/]*@/i.test(text);
  nugetSeen.set(path, { stamp, holds });
  return holds;
}

registerSecretCondition("nuget-credentials", nugetConfigHoldsCredentials);
