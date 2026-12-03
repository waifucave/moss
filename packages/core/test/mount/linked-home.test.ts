// A MOSS home reached through a symbolic link (an atomic Linux whose /home is a link, a HOME put behind one): the launcher
// refuses a scratch path with a link in it (ELOOP, exit 125), so the engine passes the folder as the disk resolves it to
// `--mount`, takes the three `--expect` identities on that same path, and the point it mounts is the one the sandbox matches
// (it matches real paths); the bot still reaches the mount by its usual spelling. No sudo: the link is one made in a temp folder.
import { afterEach, describe, expect, test } from "bun:test";
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commandSandboxFor, MOUNT_WRITES_RUNTIME_MIN, type CommandSandboxDeps } from "../../src/mount/command-sandbox";
import { formALink } from "../../src/mount/form-a";
import { LiveMounts } from "../../src/fence/live-mounts";
import { MountManager } from "../../src/mount/manager";
import { mountHomePatterns } from "../../src/fence/mount-homes";

const temps: string[] = [];
afterEach(() => { for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true }); });

const POSIX = process.platform !== "win32";
const idOf = (p: string) => { const st = lstatSync(p, { bigint: true }); return `${st.dev}:${st.ino}`; };

/** `<root>/real/.moss/scratch/luna` (made) and the same folder as the daemon might spell it: `<root>/link/.moss/scratch/luna`. */
function linkedWorld() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "linked-home-")));
  temps.push(root);
  const real = join(root, "real");
  mkdirSync(join(real, ".moss", "scratch", "luna"), { recursive: true });
  symlinkSync(real, join(root, "link"));
  return { real: join(real, ".moss", "scratch", "luna"), literal: join(root, "link", ".moss", "scratch", "luna"), mossReal: join(real, ".moss"), mossLiteral: join(root, "link", ".moss") };
}

describe.skipIf(!POSIX)("a scratch folder reached through a link", () => {
  test("the manager's point and its three identities are on the canonical path; the bot's usual spelling is the same folder", async () => {
    const w = linkedWorld();
    const m = new MountManager({ os: "linux", live: new LiveMounts(), support: () => ({ scope: "command" }), others: () => [{ name: "Studio", online: true }], profileGuard: () => true, uid: process.getuid!() });
    m.attach("s1", w.literal);
    const points = await m.prepare("s1");
    expect(points.length).toBe(1);
    const p = points[0]!;
    expect(p.point).toBe(join(w.real, "home", "Studio"));
    expect(p.expect).toBe([w.real, join(w.real, "home"), p.point].map(idOf).join(","));
    // No link in the path the launcher is given.
    expect(realpathSync.native(p.point)).toBe(p.point);
    // The bot's own spelling is the very same folder.
    expect(statSync(join(w.literal, "home", "Studio")).ino).toBe(statSync(p.point).ino);
  });

  test("the launcher's stage names the canonical point and the identities on it; a granted write re-opens the canonical own home/ and both spellings stay denied", async () => {
    const w = linkedWorld();
    const m = new MountManager({ os: "linux", live: new LiveMounts(), support: () => ({ scope: "command" }), others: () => [{ name: "Studio", online: true }], profileGuard: () => true, uid: process.getuid!() });
    const deps: CommandSandboxDeps = {
      os: "linux", mounts: m, runtime: MOUNT_WRITES_RUNTIME_MIN,
      linux: { mossMount: "/usr/lib/moss/moss-mount", bwrap: "/usr/bin/bwrap" },
      requests: () => async () => ({}), writable: () => true, fds: { socketpair: () => [10, 11], pipeHolding: () => 12, close: () => {} },
      // The real link maker, with its socket stubbed out: its argv is what the launcher would get.
      link: (o) => formALink({ ...o, startMs: 60_000, connect: async () => ({ write: (b: Uint8Array) => b.length, flush() {}, end() {} }) }),
      writes: { take: () => [{ computer: "Studio" }] },
    };
    // The drawn settings spell the daemon's own (linked) scratch folder: its patterns and literal, as a daemon whose home is linked would draw.
    const base = () => ({ enabled: true, filesystem: { allowWrite: [w.literal], denyRead: [], denyWrite: [...mountHomePatterns(w.mossLiteral, "linux"), join(w.literal, "home")] } });
    const c = commandSandboxFor(deps, { id: "s1", scratch: w.literal }, base);
    const a = await c.sandboxFor({ command: "touch home/Studio/x", cwd: w.literal, background: false, attempt: 0, toolUseId: "toolu_1" });
    const point = join(w.real, "home", "Studio");
    const argv = a.launcher!.outer![0]!.argv;
    expect(argv[argv.indexOf("--mount") + 1]).toBe(point);
    expect(argv[argv.indexOf("--expect") + 1]).toBe([w.real, join(w.real, "home"), point].map(idOf).join(","));
    expect(argv.some((x) => x.startsWith(w.mossLiteral.replace(/\/\.moss$/, "/link")))).toBe(false);
    const fs = a.filesystem as { allowWrite: string[]; denyWrite: string[]; allowWriteWithin?: string[] };
    expect(fs.allowWrite).toContain(point);
    expect(fs.allowWriteWithin).toEqual([join(w.real, "home")]);
    // The pattern matching the own home/ is dropped in either spelling; the plain denies stay (denies only grow) and the canonical own home/ is named.
    for (const root of [w.mossLiteral, w.mossReal]) expect(fs.denyWrite).not.toContain(mountHomePatterns(root, "linux")[0]!);
    expect(fs.denyWrite).toContain(join(w.literal, "home"));
    expect(fs.denyWrite).toContain(join(w.real, "home"));
    // The botless pattern is untouched.
    expect(fs.denyWrite).toContain(mountHomePatterns(w.mossLiteral, "linux")[1]!);
    c.end("test over");
  });
  // What the daemon really has behind a linked HOME: the MOSS home as it holds it (never resolved: the session's scratch is spelt
  // through the link) and the settings drawn on the fence's canonical one.
  test("the drawn settings canonical, the session's scratch through the link (the daemon's own case): the points are re-opened and the canonical own home/ is named", async () => {
    const w = linkedWorld();
    const m = new MountManager({ os: "linux", live: new LiveMounts(), support: () => ({ scope: "command" }), others: () => [{ name: "Studio", online: true }], profileGuard: () => true, uid: process.getuid!() });
    const deps: CommandSandboxDeps = {
      os: "linux", mounts: m, runtime: MOUNT_WRITES_RUNTIME_MIN,
      linux: { mossMount: "/usr/lib/moss/moss-mount", bwrap: "/usr/bin/bwrap" },
      requests: () => async () => ({}), writable: () => true, fds: { socketpair: () => [10, 11], pipeHolding: () => 12, close: () => {} },
      link: (o) => formALink({ ...o, startMs: 60_000, connect: async () => ({ write: (b: Uint8Array) => b.length, flush() {}, end() {} }) }),
      writes: { take: () => [{ computer: "Studio" }] },
    };
    const base = () => ({ enabled: true, filesystem: { allowWrite: [w.real], denyRead: [], denyWrite: [...mountHomePatterns(w.mossReal, "linux"), join(w.real, "home")] } });
    const c = commandSandboxFor(deps, { id: "s1", scratch: w.literal }, base);
    const a = await c.sandboxFor({ command: "touch home/Studio/x", cwd: w.literal, background: false, attempt: 0, toolUseId: "toolu_1" });
    const point = join(w.real, "home", "Studio");
    const fs = a.filesystem as { allowWrite: string[]; denyWrite: string[]; allowWriteWithin?: string[] };
    expect(fs.allowWrite).toContain(point);
    expect(fs.allowWriteWithin).toEqual([join(w.real, "home")]);
    expect(fs.denyWrite).not.toContain(mountHomePatterns(w.mossReal, "linux")[0]!);
    expect(fs.denyWrite).toContain(join(w.real, "home"));
    expect(fs.denyWrite).toContain(mountHomePatterns(w.mossReal, "linux")[1]!);
    c.end("test over");
  });
});
