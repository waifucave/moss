// One text value of the Windows registry, read in place. `reg.exe` answers the same question by starting a program, which
// holds the thread that starts it for as long as the disk takes: a lookup the engine repeats never does that.
import { ffiLib, ffiPtr } from "./ffi";

const ROOTS = { HKLM: 0xffffffff80000002n, HKCU: 0xffffffff80000001n } as const;
const RRF_RT_REG_SZ = 0x2;
const RRF_RT_REG_EXPAND_SZ = 0x4;
/** The value as it is stored, as `reg query` prints it: no `%NAME%` is filled in. */
const RRF_NOEXPAND = 0x10000000;
const VIEW = { "64": 0x10000, "32": 0x20000 } as const;
const ERROR_FILE_NOT_FOUND = 2;

/** The text of `length` bytes RegGetValueW gave (its closing zero counted), or null for anything that isn't one string. */
export function registryText(bytes: Buffer, length: number): string | null {
  if (length < 2 || length > bytes.length || length % 2 !== 0 || bytes.readUInt16LE(length - 2) !== 0) return null;
  const text = bytes.toString("utf16le", 0, length - 2);
  return text.includes("\0") ? null : text;
}

/** The value, `null` when the key or the value isn't there, `undefined` when it couldn't be read here (another OS, another
 *  type, no access): the caller's own way of asking is then the fallback. */
export function registryValue(root: keyof typeof ROOTS, key: string, name: string, view?: keyof typeof VIEW): string | null | undefined {
  if (process.platform !== "win32") return undefined;
  const api = ffiLib("win-registry", "advapi32.dll", { RegGetValueW: { args: ["u64", "ptr", "ptr", "u32", "ptr", "ptr", "ptr"], returns: "i32" } });
  if (api === null) return undefined;
  const bytes = Buffer.alloc(8192);
  const length = new Uint32Array([bytes.length]);
  const flags = RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ | RRF_NOEXPAND | (view === undefined ? 0 : VIEW[view]);
  const r = Number(api.RegGetValueW!(ROOTS[root], ffiPtr(Buffer.from(`${key}\0`, "utf16le")), ffiPtr(Buffer.from(`${name}\0`, "utf16le")), flags, null, ffiPtr(bytes), ffiPtr(length)));
  if (r === ERROR_FILE_NOT_FOUND) return null;
  return r === 0 ? registryText(bytes, length[0]!) ?? undefined : undefined;
}
