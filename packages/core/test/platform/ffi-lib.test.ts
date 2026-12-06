// The ffi loader's cache: one library per key AND symbol list. A second caller that asks the same key for other symbols gets those
// symbols (it once got the first caller's library, so its symbol was undefined: the SDDL alias lookup's `LocalFree`, after the
// known-folder lookup had opened kernel32 under the same key with `lstrlenW` alone). Runs on every system (a library each has).
import { describe, expect, test } from "bun:test";
import { ffiLib } from "../../src/platform/ffi";

const target = process.platform === "win32"
  ? { path: "kernel32.dll", a: "GetCurrentProcessId", b: "GetCurrentThreadId" }
  : process.platform === "darwin"
    ? { path: "libSystem.B.dylib", a: "getpid", b: "getppid" }
    : { path: "libc.so.6", a: "getpid", b: "getppid" };
const sym = (name: string) => ({ [name]: { args: [], returns: "i32" } });

describe("the ffi loader's cache", () => {
  test("the same key with other symbols is another library with those symbols; the same key and symbols is the one library", () => {
    const first = ffiLib("ffi-lib-test-key", target.path, sym(target.a));
    expect(first).not.toBeNull();
    expect(typeof first![target.a]).toBe("function");
    const second = ffiLib("ffi-lib-test-key", target.path, sym(target.b));
    expect(second).not.toBeNull();
    expect(typeof second![target.b]).toBe("function");
    expect(second![target.a]).toBeUndefined();
    expect(ffiLib("ffi-lib-test-key", target.path, sym(target.a))).toBe(first);
    expect(ffiLib("ffi-lib-test-key", target.path, { ...sym(target.a), ...sym(target.b) })).not.toBe(first);
  });
  test("a library that isn't there is null, and stays null", () => {
    expect(ffiLib("ffi-lib-test-missing", "no-such-library-here.dll", sym("x"))).toBeNull();
    expect(ffiLib("ffi-lib-test-missing", "no-such-library-here.dll", sym("x"))).toBeNull();
  });
});
