// A command's answer on a Mac (src/mount/command-sandbox.ts `macCommandSandboxFor`, `combineCommandSandboxes`): the
// session's settings as they are for a command with no write grant; a command holding a grant on a live point gets that
// point re-opened for writes (the one pattern over its own `home/` dropped, the literal kept and named in
// `allowWriteWithin`) and the helper's write lock opened until its spawn ends; one answer carries the socket disk's
// settings and the live folders' writes together.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SandboxSettingsConfig } from "@waifucave/clover-agent-sdk";
import { combineCommandSandboxes, macCommandSandboxFor, writeClosedLine, type CommandSandboxHook } from "../../src/mount/command-sandbox";
import { openSandbox } from "../../src/fence/open-level";
import type { PlaceState } from "../../src/mount/manager";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function place() {
  const moss = join(realpathSync(mkdtempSync(join(tmpdir(), "mac-cs-"))), ".moss");
  dirs.push(join(moss, ".."));
  const scratch = join(moss, "scratch", "luna");
  const point = join(scratch, "home", "Studio");
  mkdirSync(point, { recursive: true });
  const pattern = `${join(moss, "scratch")}/*/home`;
  const base: SandboxSettingsConfig = { enabled: true, allowUnsandboxedCommands: true, filesystem: { allowWrite: [scratch], denyWrite: [pattern, `${join(moss, "scratch")}/_/*/home`], denyRead: [] } } as SandboxSettingsConfig;
  return { moss, scratch, point, pattern, base };
}

function deps(o: { point: string; granted: string[]; live?: boolean; exists?: (path: string) => boolean }) {
  const held: string[] = [];
  const told: string[] = [];
  const state = new Map<string, PlaceState>([["Studio", o.live === false ? { kind: "unavailable", why: "x" } : { kind: "live", point: o.point }]]);
  return {
    held, told,
    d: {
      mounts: {
        state: () => state,
        holdWritable: (_s: string, c: string) => { held.push(`+${c}`); return () => held.push(`-${c}`); },
        tell: (_s: string, l: string) => told.push(l),
      },
      writes: { take: () => o.granted.map((computer) => ({ computer })) },
      ...(o.exists === undefined ? {} : { exists: o.exists }),
    },
  };
}

const call = { command: "echo hi > home/Studio/a.txt", cwd: "/", background: false, attempt: 0, toolUseId: "toolu_1" };

describe("a command's answer on a Mac", () => {
  test("no write grant: the session's settings as they are (without the outside-the-sandbox keys), nothing held", async () => {
    const p = place();
    const x = deps({ point: p.point, granted: [] });
    const m = macCommandSandboxFor(x.d, { id: "s1", scratch: p.scratch }, () => structuredClone(p.base));
    const a = await m.sandboxFor(call);
    expect(a.filesystem).toEqual(p.base.filesystem);
    expect("allowUnsandboxedCommands" in a).toBe(false);
    expect(x.held).toEqual([]);
  });

  test("a grant on a live point: the point re-opened for writes, the helper's write lock held until the spawn ends", async () => {
    const p = place();
    const x = deps({ point: p.point, granted: ["Studio"] });
    const m = macCommandSandboxFor(x.d, { id: "s1", scratch: p.scratch }, () => structuredClone(p.base));
    const a = await m.sandboxFor(call);
    const fs = a.filesystem as { allowWrite: string[]; denyWrite: string[]; allowWriteWithin: string[] };
    expect(fs.allowWrite).toContain(p.point);
    expect(fs.denyWrite).not.toContain(p.pattern);
    expect(fs.denyWrite).toContain(join(p.scratch, "home"));
    expect(fs.denyWrite).toContain(`${join(p.moss, "scratch")}/_/*/home`);
    expect(fs.allowWriteWithin).toEqual([join(p.scratch, "home")]);
    expect(x.held).toEqual(["+Studio"]);
    m.ended(a);
    m.ended(a);
    expect(x.held).toEqual(["+Studio", "-Studio"]);
  });

  test("a session with no sandbox: a command with a grant holds the helper's write lock until it ends, and has no sandbox; the bot's socket disk isn't asked", async () => {
    const p = place();
    const x = deps({ point: p.point, granted: ["Studio"] });
    const mount = (s: { id: string; scratch: string }, base: () => SandboxSettingsConfig) => macCommandSandboxFor(x.d, s, base);
    const disk = (() => ({ sandboxFor: async () => { throw new Error("the disk was asked"); }, end: () => {} })) as unknown as CommandSandboxHook;
    const m = combineCommandSandboxes(disk, mount)!({ id: "s1", scratch: p.scratch }, openSandbox)!;
    const first = await m.sandboxFor(call), second = await m.sandboxFor({ ...call, toolUseId: "toolu_2" });
    expect([first, second]).toEqual([{ enabled: false }, { enabled: false }]);
    // Each command has its own hold: one that ends leaves the other's.
    m.ended?.(first);
    expect(x.held).toEqual(["+Studio", "+Studio", "-Studio"]);
    m.ended?.(second);
    expect(x.held).toEqual(["+Studio", "+Studio", "-Studio", "-Studio"]);
  });

  test("a grant on an environment whose folder isn't live: the settings as they are; a point said not to be there: closed, the bot told", async () => {
    const p = place();
    const off = deps({ point: p.point, granted: ["Studio"], live: false });
    expect((await macCommandSandboxFor(off.d, { id: "s1", scratch: p.scratch }, () => structuredClone(p.base)).sandboxFor(call)).filesystem).toEqual(p.base.filesystem);
    const gone = deps({ point: join(p.scratch, "home", "Nowhere"), granted: ["Studio"], exists: () => false });
    const a = await macCommandSandboxFor(gone.d, { id: "s1", scratch: p.scratch }, () => structuredClone(p.base)).sandboxFor(call);
    expect(a.filesystem).toEqual(p.base.filesystem);
    expect(gone.told).toEqual([writeClosedLine("Studio", "missing")]);
    expect(gone.held).toEqual([]);
  });

  test("a live point is never looked at by the engine: the mount's own state says it is there", async () => {
    const p = place();
    // Not on disk at all: had it been looked at, it would be closed as missing.
    const x = deps({ point: join(p.scratch, "home", "Nowhere"), granted: ["Studio"] });
    await macCommandSandboxFor(x.d, { id: "s1", scratch: p.scratch }, () => structuredClone(p.base)).sandboxFor(call);
    expect(x.told).toEqual([]);
    expect(x.held).toEqual(["+Studio"]);
  });

  test("the session ends with a command running: its hold ends", async () => {
    const p = place();
    const x = deps({ point: p.point, granted: ["Studio"] });
    const m = macCommandSandboxFor(x.d, { id: "s1", scratch: p.scratch }, () => structuredClone(p.base));
    await m.sandboxFor(call);
    m.end("the session ended");
    expect(x.held).toEqual(["+Studio", "-Studio"]);
  });
});

describe("a bot's conversation (its outside-the-sandbox card on): no answer carries allowUnsandboxedCommands or excludedCommands", () => {
  const conv = (p: ReturnType<typeof place>) => () => ({ ...structuredClone(p.base), allowUnsandboxedCommands: true, excludedCommands: ["docker"] }) as SandboxSettingsConfig;
  const outside = (a: object) => ["allowUnsandboxedCommands", "excludedCommands"].filter((k) => k in a);
  const diskHook = (withDisk: boolean): CommandSandboxHook => (_s, base) => ({
    // As SF5's hook answers: without the two keys; with a disk, its socket root added.
    sandboxFor: async () => { const { allowUnsandboxedCommands: _a, excludedCommands: _e, ...s } = base() as SandboxSettingsConfig & { excludedCommands?: string[] }; return (withDisk ? { ...s, unixSocketRoots: ["/Volumes/disk"] } : s) as SandboxSettingsConfig; },
    end: () => {},
  });
  for (const withDisk of [false, true]) for (const granted of [[], ["Studio"]]) {
    test(`${withDisk ? "with" : "without"} a disk, ${granted.length > 0 ? "with" : "without"} a mount write`, async () => {
      const p = place();
      const x = deps({ point: p.point, granted });
      const mount = (s: { id: string; scratch: string }, base: () => SandboxSettingsConfig) => macCommandSandboxFor(x.d, s, base);
      // The mount alone, and the disk with the mount (one answer).
      for (const hook of [mount as unknown as CommandSandboxHook, combineCommandSandboxes(diskHook(withDisk), mount)!]) {
        const a = await hook({ id: "s1", scratch: p.scratch, bot: "luna" }, conv(p))!.sandboxFor(call);
        expect(outside(a)).toEqual([]);
        expect(a.enabled).toBe(true);
        if (granted.length > 0) expect((a.filesystem as { allowWrite: string[] }).allowWrite).toContain(p.point);
      }
    });
  }
});

describe("one answer for the socket disk and the live folders", () => {
  test("the disk's answer first, the point's writes over it; each end reaches both, the disk's by its own answer", async () => {
    const p = place();
    const x = deps({ point: p.point, granted: ["Studio"] });
    const diskEnded: object[] = [];
    const disk: CommandSandboxHook = (_s, base) => ({
      sandboxFor: async () => { const s = base(); return { ...s, filesystem: { ...s.filesystem, allowWrite: [...(s.filesystem?.allowWrite ?? []), "/Volumes/disk"] }, unixSocketRoots: ["/Volumes/disk"] } as SandboxSettingsConfig; },
      ended: (a) => diskEnded.push(a),
      end: () => {},
    });
    const hook = combineCommandSandboxes(disk, (s, base) => macCommandSandboxFor(x.d, s, base))!;
    const h = hook({ id: "s1", scratch: p.scratch, bot: "luna" }, () => structuredClone(p.base))!;
    const a = await h.sandboxFor(call);
    const fs = a.filesystem as { allowWrite: string[] };
    expect(fs.allowWrite).toEqual(expect.arrayContaining(["/Volumes/disk", p.point]));
    expect((a as { unixSocketRoots?: string[] }).unixSocketRoots).toEqual(["/Volumes/disk"]);
    h.ended!(a);
    expect(diskEnded.length).toBe(1);
    expect(diskEnded[0]).not.toBe(a);
    expect(x.held).toEqual(["+Studio", "-Studio"]);
    // With either side absent, the other alone.
    expect(combineCommandSandboxes(disk, undefined)).toBe(disk);
    expect(combineCommandSandboxes(undefined, undefined)).toBeUndefined();
  });

  test("no grant: the disk's answer itself, untouched", async () => {
    const p = place();
    const x = deps({ point: p.point, granted: [] });
    let given: object | undefined;
    const disk: CommandSandboxHook = (_s, base) => ({ sandboxFor: async () => { const { allowUnsandboxedCommands: _a, ...rest } = base(); given = rest; return given as SandboxSettingsConfig; }, end: () => {} });
    const h = combineCommandSandboxes(disk, (s, base) => macCommandSandboxFor(x.d, s, base))!({ id: "s1", scratch: p.scratch }, () => structuredClone(p.base))!;
    expect(await h.sandboxFor(call)).toBe(given as SandboxSettingsConfig);
  });
});
