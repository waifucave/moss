// The person's own part of the Windows registry (HKEY_CURRENT_USER), read and written by the system's own calls in this process. No
// program is started for it: starting one, `reg.exe` too, holds the thread that starts it for as long as the disk takes to read the
// program, and a busy machine once took nine seconds over it.
import { ffiLib, ffiPtr } from "./ffi";

/** Keys by their path under HKEY_CURRENT_USER. */
export interface UserRegistry {
  has(key: string): boolean;
  /** Makes the key where it isn't there and sets its default value; whether that worked. */
  set(key: string, text: string): boolean;
  /** Takes the key away with all that is in it; one that isn't there is fine. */
  remove(key: string): void;
}

const HKCU = 0xffff_ffff_8000_0001n, KEY_READ = 0x2_0019, KEY_WRITE = 0x2_0006, REG_SZ = 1;

const wide = (s: string): Uint16Array => {
  if (s.includes("\0")) throw new Error("a registry name or value has no zero in it");
  return Uint16Array.from(`${s}\0`, (c) => c.charCodeAt(0));
};

export function userRegistry(): UserRegistry {
  const lib = () => ffiLib("user-registry", "advapi32.dll", {
    RegOpenKeyExW: { args: ["u64", "ptr", "u32", "u32", "ptr"], returns: "i32" },
    RegCreateKeyExW: { args: ["u64", "ptr", "u32", "ptr", "u32", "u32", "ptr", "ptr", "ptr"], returns: "i32" },
    RegSetValueExW: { args: ["u64", "ptr", "u32", "u32", "ptr", "u32"], returns: "i32" },
    RegDeleteTreeW: { args: ["u64", "ptr"], returns: "i32" },
    RegCloseKey: { args: ["u64"], returns: "i32" },
  });
  return {
    has(key) {
      const a = lib();
      if (a === null) return false;
      const name = wide(key), out = new BigUint64Array(1);
      if (a.RegOpenKeyExW!(HKCU, ffiPtr(name), 0, KEY_READ, ffiPtr(out)) !== 0) return false;
      a.RegCloseKey!(out[0]!);
      return true;
    },
    set(key, text) {
      const a = lib();
      if (a === null) return false;
      const name = wide(key), value = wide(text), out = new BigUint64Array(1);
      if (a.RegCreateKeyExW!(HKCU, ffiPtr(name), 0, null, 0, KEY_WRITE, null, ffiPtr(out), null) !== 0) return false;
      const done = a.RegSetValueExW!(out[0]!, null, 0, REG_SZ, ffiPtr(value), value.byteLength) === 0;
      a.RegCloseKey!(out[0]!);
      return done;
    },
    remove(key) {
      const a = lib();
      // An empty name would mean everything the person has.
      if (a === null || key === "") return;
      const name = wide(key);
      a.RegDeleteTreeW!(HKCU, ffiPtr(name));
    },
  };
}
