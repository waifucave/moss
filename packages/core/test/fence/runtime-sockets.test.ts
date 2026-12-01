import { describe, expect, test } from "bun:test";
import { runtimeSocketSettings } from "../../src/fence/runtime-sockets";

const shim = ["/opt/moss/moss-core", "__linux-sandbox-shim"];
describe("a runtime session's own Unix sockets: what is added to its sandbox settings", () => {
  test("Linux with the supervisor: an inner shim stage with the roots as data, ready, and host-decided sockets", () => {
    const s = runtimeSocketSettings({ os: "linux", roots: ["/h/.moss/scratch/luna"], shimArgv: shim, namesMode: true, arch: "x64" }) as { launcher: { inner: { argv: string[]; ready: boolean }[]; unixSockets: string; outer?: unknown } };
    expect(s.launcher.unixSockets).toBe("host");
    expect(s.launcher.outer).toBeUndefined();
    expect(s.launcher.inner).toHaveLength(1);
    expect(s.launcher.inner[0]!.ready).toBe(true);
    expect(s.launcher.inner[0]!.argv).toEqual([...shim, "--inner", "--roots", '["/h/.moss/scratch/luna"]', "--ready-fd", "{ready}"]);
  });
  test("nothing where the supervisor can't run (older mode, another architecture) or no clean root: the runtime keeps its blanket refusal", () => {
    expect(runtimeSocketSettings({ os: "linux", roots: ["/s"], shimArgv: shim, namesMode: false, arch: "x64" })).toEqual({});
    expect(runtimeSocketSettings({ os: "linux", roots: ["/s"], shimArgv: shim, namesMode: true, arch: null })).toEqual({});
    for (const bad of ["/", "rel", "/a/../b", "/a/./b", ""]) expect(runtimeSocketSettings({ os: "linux", roots: [bad], shimArgv: shim, namesMode: true, arch: "x64" })).toEqual({});
    expect(runtimeSocketSettings({ os: "windows", roots: ["/s"] })).toEqual({});
  });
  test("macOS: the roots go to the Seatbelt rule", () => {
    expect(runtimeSocketSettings({ os: "macos", roots: ["/Users/u/.moss/scratch/luna", "/Users/u/.moss/scratch/luna"] })).toEqual({ unixSocketRoots: ["/Users/u/.moss/scratch/luna"] });
  });
});
