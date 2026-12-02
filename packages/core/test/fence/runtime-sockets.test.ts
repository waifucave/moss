import { describe, expect, test } from "bun:test";
import { runtimeSocketSettings, withOwnSockets } from "../../src/fence/runtime-sockets";
import { botSandbox, BOT_SANDBOX } from "../../src/runtime-sdk/turn-loop/driver";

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
  test("macOS: no Seatbelt socket roots are passed (gated: a socket another program bound can be moved into a root, then connected)", () => {
    expect(runtimeSocketSettings({ os: "macos", roots: ["/Users/u/.moss/scratch/luna", "/Users/u/.moss/scratch/luna"] })).toEqual({});
  });
  test("a bot-side session's sandbox says allowUnsandboxedCommands: false EXPLICITLY, whatever the host's settings (and the socket settings) say: the session's own override path runs before any per-command call", () => {
    const withSockets = { ...runtimeSocketSettings({ os: "linux", roots: ["/s"], shimArgv: shim, namesMode: true, arch: "x64" }), allowUnsandboxedCommands: true, excludedCommands: ["git"] };
    const final = botSandbox(withSockets as never);
    expect(final.allowUnsandboxedCommands).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(final, "allowUnsandboxedCommands")).toBe(true);
    expect(final.enabled).toBe(true);
    expect(botSandbox({} as never).allowUnsandboxedCommands).toBe(false); // omitted by the host: still set, not left to the runtime's default (which honours the override)
    expect(BOT_SANDBOX.allowUnsandboxedCommands).toBe(false);
  });
});

describe("withOwnSockets: only a socket folder the sandbox already lets the session write", () => {
  const opts = { os: "linux" as const, namesMode: true, arch: "x64" as const, shimArgv: ["/bin/shim"] };
  test("a scratch folder inside an allowed write root gets the stage; one outside every write root gets nothing, and no write root is widened", () => {
    const base = { filesystem: { allowWrite: ["/home/u/moss/scratch/_/s1"], denyWrite: ["/home/u/moss/run"] } };
    const added = withOwnSockets(base, { ...opts, roots: ["/home/u/moss/scratch/_/s1"] });
    expect((added as { launcher?: unknown }).launcher).toBeDefined();
    expect(added.filesystem).toEqual(base.filesystem);
    const outside = withOwnSockets(base, { ...opts, roots: ["/home/u/moss/scratch/_/s2"] });
    expect(outside).toBe(base);
    expect(withOwnSockets(base, { ...opts, roots: [] })).toBe(base);
    const under = withOwnSockets({ filesystem: { allowWrite: ["/home/u/moss/scratch"] } }, { ...opts, roots: ["/home/u/moss/scratch/_/s1"] });
    expect((under as { launcher?: unknown }).launcher).toBeDefined();
    expect(withOwnSockets({ filesystem: { allowWrite: ["/home/u/moss/scratch/_/s10"] } }, { ...opts, roots: ["/home/u/moss/scratch/_/s1"] })).toEqual({ filesystem: { allowWrite: ["/home/u/moss/scratch/_/s10"] } });
  });
  test("macOS and Windows: nothing, as for a bot", () => {
    const base = { filesystem: { allowWrite: ["/s"] } };
    expect(withOwnSockets(base, { ...opts, os: "macos", roots: ["/s"] })).toEqual(base);
    expect(withOwnSockets(base, { ...opts, os: "windows", roots: ["/s"] })).toEqual(base);
  });
});
