// `moss-core __ffi-probe` (src/ffi-probe.ts): bun:ffi reaches the C library and gets this process's pid. The compiled
// binary's own run is `build:daemon --smoke`'s, on each CI machine.
import { expect, test } from "bun:test";
import { ffiPidCall, runFfiProbe, runNsOwnerProbe, runNsParkProbe, runPeerPidProbe } from "../src/ffi-probe";

test("each OS the daemon ships for has its pid call, and nothing else claims one", () => {
  expect(ffiPidCall("darwin")).toEqual({ lib: "libSystem.B.dylib", symbol: "getpid" });
  expect(ffiPidCall("linux")).toEqual({ lib: "libc.so.6", symbol: "getpid" });
  expect(ffiPidCall("win32")).toEqual({ lib: "kernel32.dll", symbol: "GetCurrentProcessId" });
  expect(ffiPidCall("freebsd")).toBeUndefined();
  expect(runFfiProbe("freebsd").ok).toBe(false);
});

test("on this machine the C library answers this process's pid", () => {
  const r = runFfiProbe();
  expect(r.line).toBe(`ffi: ok (${ffiPidCall(process.platform)!.lib} ${ffiPidCall(process.platform)!.symbol}() = ${process.pid}, this process)`);
  expect(r.ok).toBe(true);
});

test("the bridge's peer-pid check answers this process's pid on a socket to itself (none on Windows)", async () => {
  const r = await runPeerPidProbe();
  expect(r.ok, r.line).toBe(true);
  expect(r.line).toMatch(process.platform === "win32" ? /^peer-pid: none on Windows/ : new RegExp(`^peer-pid: ok .* = ${process.pid}, this process\\)$`));
});

test("a session's namespace call (NS_GET_USERNS through bun:ffi) answers on Linux, and other systems say they have none", () => {
  const r = runNsOwnerProbe();
  expect(r.ok, r.line).toBe(true);
  expect(r.line).toMatch(process.platform === "linux" ? /^ns-owner: ok \(ioctl NS_GET_USERNS/ : /^ns-owner: none on /);
  expect(runNsOwnerProbe("win32").line).toMatch(/^ns-owner: none on win32/);
});

test("the quarantine's takeover call answers on Linux (dup3, close-on-exec), and other systems say they have none", () => {
  const r = runNsParkProbe();
  expect(r.ok, r.line).toBe(true);
  expect(r.line).toMatch(process.platform === "linux" ? /^ns-park: ok \(dup3 / : /^ns-park: none on /);
  expect(runNsParkProbe("win32").line).toMatch(/^ns-park: none on win32/);
});
