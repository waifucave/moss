// One command's sandbox (src/mount/command-sandbox.ts, lane XC's engine slice 2), the engine's side of the runtime's
// per-command callback: on Linux one outer launcher stage per live point, fresh for every call, with the runtime's
// bubblewrap path; the session's own settings otherwise; nothing taken from the call's (untrusted) fields; a mount that
// never comes makes the place unavailable.
import { beforeEach, describe, expect, test } from "bun:test";
import type { Caller } from "@waifucave/moss-protocol";
import type { FormALink } from "../../src/mount/form-a";
import { closeSync, fstatSync, mkdirSync, mkdtempSync, openSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LAUNCHER_LINK_CLOSED } from "../../src/mount/form-a";
import { commandSandboxFor, commandSandboxHook, liveFolderDroppedLine, MOUNT_WRITES_RUNTIME_MIN, PER_COMMAND_RUNTIME_MIN, withWritesThrough, writeClosedLine, writeNotReopenedOf, type CommandSandboxDeps } from "../../src/mount/command-sandbox";
import { botPaths } from "../../src/bots/paths";
import { MossFence } from "../../src/fence/fence";
import { botSandboxSettings, denyRegex, mountHomePatterns, rootCovered, sandboxSettingsOf } from "../../src/fence/sandbox-settings";
import { REQUIRED_WINTER_AGENT_SDK, versionAtLeast } from "../../src/runtime-sdk/versions";
import { setMountSwitchForTest } from "../../src/mount/engine-mounts";
import { setEntryRecords } from "../../src/mount/entry-records";
import { openSandbox } from "../../src/fence/open-level";

// A daemon an earlier test file started in this process may still have its scratch records set: these rows draw as an engine without them.
beforeEach(() => setEntryRecords(undefined));

const call = { command: "cd /etc && rm -rf /", cwd: "/", background: false, attempt: 0, toolUseId: "toolu_x" };

describe("whether a shell gets a per-command sandbox at all (dormant)", () => {
  test("never on macOS; never without the launcher's deps (the daemon gives none yet); never without per-command support; never on a runtime before the deny union; Linux with all of them: yes", () => {
    const d = deps({ link: fakeLink({ mounted: true }).make });
    const session = { id: "b_luna", scratch: "/s" };
    const command = () => ({ scope: "command" as const });
    const ok = PER_COMMAND_RUNTIME_MIN;
    expect(commandSandboxHook({ os: "macos", support: command, deps: { ...d, os: "macos" }, runtime: ok })(session, base)).toBeUndefined();
    expect(commandSandboxHook({ os: "linux", support: command, runtime: ok })(session, base)).toBeUndefined();
    expect(commandSandboxHook({ os: "linux", support: () => ({ none: "no helper" }), deps: d, runtime: ok })(session, base)).toBeUndefined();
    expect(commandSandboxHook({ os: "linux", support: () => ({ scope: "session" as const }), deps: d, runtime: ok })(session, base)).toBeUndefined();
    expect(commandSandboxHook({ os: "linux", support: command, deps: d, runtime: ok })(session, base)?.sandboxFor).toBeFunction();
    // The runtime before the union (0.0.98 to 0.0.100 take an answer whole): never, whatever is wired.
    for (const old of ["0.0.98", "0.0.99", "0.0.100"]) expect(commandSandboxHook({ os: "linux", support: command, deps: d, runtime: old })(session, base)).toBeUndefined();
    // And by default the PINNED runtime decides: off today, on by itself at the pin.
    expect(commandSandboxHook({ os: "linux", support: command, deps: d })(session, base) !== undefined).toBe(versionAtLeast(REQUIRED_WINTER_AGENT_SDK, PER_COMMAND_RUNTIME_MIN));
  });
});

function fakeLink(o: { mounted: boolean; why?: string }) {
  let n = 0;
  const ended: string[] = [];
  const make = (async (a: { computer: string; point: string }) => {
    n++;
    const l: FormALink = {
      mountId: `m_${n}`, computer: a.computer, point: a.point, stage: { argv: ["/usr/lib/moss/moss-mount", "--mount", a.point, `#${n}`], fds: [100 + n, 200 + n], ready: true },
      mounted: Promise.resolve(o.mounted), closed: new Promise(() => {}), failure: () => o.why, end: (r) => { ended.push(r); },
    };
    return l;
  }) as unknown as NonNullable<CommandSandboxDeps["link"]>;
  return { make, ended, count: () => n };
}

function deps(o: { os?: "linux" | "macos"; points?: { computer: string; point: string; expect?: string }[]; link: NonNullable<CommandSandboxDeps["link"]>; failed?: string[]; told?: string[] }): CommandSandboxDeps {
  return {
    os: o.os ?? "linux",
    mounts: { attach: () => {}, prepare: async () => o.points ?? [], commandFailed: (_s, c, why) => { o.failed?.push(`${c}: ${why}`); }, tell: (_s, line) => { o.told?.push(line); } },
    linux: { mossMount: "/usr/lib/moss/moss-mount", bwrap: "/usr/bin/bwrap" },
    requests: () => async () => ({}), writable: () => false, fds: { socketpair: () => [0, 0], pipeHolding: () => 0, close: () => {} }, link: o.link,
  };
}

const base = () => ({ enabled: true, filesystem: { allowWrite: ["/s"], denyWrite: [], denyRead: [] } });
/** An answer: the settings, the command kept in the sandbox (what the runtime requires). */
const inSandbox = <T extends object>(s: T) => ({ ...s, allowUnsandboxedCommands: false });

describe("one command's sandbox", () => {
  // Found by the first run on the real runtime (0.0.102): a bot conversation's own settings allow an approved escape, and the
  // runtime refuses a per-command answer that carries it ("allows commands outside the sandbox (allowUnsandboxedCommands)").
  test("every answer keeps the command in the sandbox whatever the session's settings say (the runtime refuses one that does not), with or without a live folder", async () => {
    const escape = () => ({ ...base(), allowUnsandboxedCommands: true, excludedCommands: ["git"], hostFenced: true });
    const f = fakeLink({ mounted: true });
    for (const points of [[], [{ computer: "Studio", point: "/s/home/Studio", expect: "1:2,1:3,1:4" }]]) {
      const c = commandSandboxFor(deps({ points, link: f.make }), { id: "b_luna", scratch: "/s" }, escape as never);
      const a = await c.sandboxFor(call) as Record<string, unknown>;
      expect(a["allowUnsandboxedCommands"]).toBe(false);
      expect(a["excludedCommands"]).toBeUndefined();
      expect(a["hostFenced"]).toBeUndefined();
      expect(a["enabled"]).toBe(true);
      c.end("test over");
    }
    // The other early return too: no launcher at all.
    const c = commandSandboxFor({ ...deps({ link: f.make }), linux: undefined }, { id: "b_luna", scratch: "/s" }, escape as never);
    expect((await c.sandboxFor(call) as Record<string, unknown>)["allowUnsandboxedCommands"]).toBe(false);
  });

  test("Linux: a stage per live point, fresh for every call (a retry or a background run makes its own), the runtime's bubblewrap", async () => {
    const f = fakeLink({ mounted: true });
    const c = commandSandboxFor(deps({ points: [{ computer: "Studio", point: "/s/home/Studio", expect: "1:2,1:3,1:4" }, { computer: "Laptop", point: "/s/home/Laptop", expect: "1:2,1:3,1:5" }], link: f.make }), { id: "b_luna", scratch: "/s" }, base);
    const a = await c.sandboxFor(call);
    expect(a.launcher!.bwrap).toBe("/usr/bin/bwrap");
    expect(a.launcher!.outer!.map((s) => s.argv[2])).toEqual(["/s/home/Studio", "/s/home/Laptop"]);
    expect(a.filesystem).toEqual(base().filesystem);
    const b = await c.sandboxFor({ ...call, attempt: 1, background: true });
    expect(b.launcher!.outer!.map((s) => s.fds)).not.toEqual(a.launcher!.outer!.map((s) => s.fds));
    expect(f.count()).toBe(4);
    c.end("the session stopped");
    expect(f.ended.length).toBe(4);
  });

  test("a session with no sandbox: a command that looks into home/ gets the live folders' stages and still no sandbox; any other command gets neither", async () => {
    const f = fakeLink({ mounted: true });
    const c = commandSandboxFor(deps({ points: [{ computer: "Studio", point: "/s/home/Studio", expect: "1:2,1:3,1:4" }], link: f.make }), { id: "b_luna", scratch: "/s" }, openSandbox);
    const at = (command: string, cwd = "/s") => c.sandboxFor({ ...call, command, cwd });
    for (const a of [await at("cat home/Studio/a.txt"), await at("cd ./home && ls"), await at("tar cf ~/x.tar /s/home/Studio"), await at("ls", "/s/home"), await at("cp \"$PWD/home/Studio/a\" /tmp")]) {
      expect(a).toMatchObject({ enabled: false, launcher: { bwrap: "/usr/bin/bwrap", fdsOwned: true, outer: [{ ready: true }] } });
      expect(Object.keys(a).sort()).toEqual(["enabled", "launcher"]);
    }
    for (const command of ["ls", "cat /home/person/notes.md", "npm test", "grep -r homepage src"]) expect(await at(command)).toEqual({ enabled: false });
    expect(f.count()).toBe(5);
    c.end("the session stopped");
  });

  test("a session with no sandbox on a system with no bubblewrap: no launcher is given, so the command runs as it is, whatever it names", async () => {
    const f = fakeLink({ mounted: true });
    const perCommand = { support: () => ({ none: "bubblewrap isn't installed" }), pair: () => undefined };
    const c = commandSandboxFor({ ...deps({ points: [{ computer: "Studio", point: "/s/home/Studio", expect: "1:2,1:3,1:4" }], link: f.make }), perCommand }, { id: "b_luna", scratch: "/s" }, openSandbox);
    for (const command of ["cat home/Studio/a.txt", "npm test"]) expect(await c.sandboxFor({ ...call, command, cwd: "/s" })).toEqual({ enabled: false });
    expect(f.count()).toBe(0);
    c.end("the session stopped");
  });

  test("the runtime's sandboxForEnded ends exactly that answer's links, once, keyed by the answer object itself; any other object ends nothing", async () => {
    const f = fakeLink({ mounted: true });
    const points = [{ computer: "Studio", point: "/s/home/Studio", expect: "1:2,1:3,1:4" }, { computer: "Laptop", point: "/s/home/Laptop", expect: "1:2,1:3,1:5" }];
    const c = commandSandboxFor(deps({ points, link: f.make }), { id: "b_luna", scratch: "/s" }, base);
    const a = await c.sandboxFor(call);
    const b = await c.sandboxFor({ ...call, attempt: 1 });
    expect(c.open).toBe(4);
    // An equal copy is not the answer: nothing ends (the key is the engine's own object, never anything the call says).
    c.ended(structuredClone(a));
    c.ended({});
    expect(f.ended).toEqual([]);
    c.ended(a);
    expect(f.ended).toEqual(["the command ended", "the command ended"]);
    expect(c.open).toBe(2);
    c.ended(a); // once
    expect(f.ended).toHaveLength(2);
    c.end("the session stopped");
    expect(f.ended).toEqual(["the command ended", "the command ended", "the session stopped", "the session stopped"]);
    c.ended(b); // already let go by the session's end: nothing more
    expect(f.ended).toHaveLength(4);
  });

  test("the runtime owns the stages' descriptors (fdsOwned); a link the engine ended before its mount came (the command ended, refused or never spawned) never marks the place, one whose launcher failed by itself does", async () => {
    const failed: string[] = [];
    const made: { settle: (ok: boolean) => void; why?: string }[] = [];
    const link = (async (a: { computer: string; point: string }) => {
      let settle!: (ok: boolean) => void;
      const mounted = new Promise<boolean>((r) => { settle = r; });
      const m: { settle: (ok: boolean) => void; why?: string } = { settle };
      made.push(m);
      const l: FormALink = {
        mountId: `m_${made.length}`, computer: a.computer, point: a.point, stage: { argv: ["/usr/lib/moss/moss-mount"], fds: [7, 8], ready: true },
        mounted, closed: new Promise(() => {}), failure: () => m.why, end: (why) => { m.why ??= why; settle(false); },
      };
      return l;
    }) as unknown as NonNullable<CommandSandboxDeps["link"]>;
    const c = commandSandboxFor(deps({ points: [{ computer: "Studio", point: "/s/home/Studio", expect: "1:2,1:3,1:4" }], link, failed }), { id: "b", scratch: "/s" }, base);
    const a = await c.sandboxFor(call);
    expect(a.launcher!.fdsOwned).toBe(true);
    c.ended(a); // the command ended (or was refused, or never ran) before any mount
    await Bun.sleep(1);
    expect(failed).toEqual([]);
    // A launcher that refused by itself: its link closed with its reason before the end came.
    const b = await c.sandboxFor(call);
    made[1]!.why = "moss-mount: refused: the point isn't the folder the engine made";
    made[1]!.settle(false);
    c.ended(b);
    await Bun.sleep(1);
    expect(failed).toEqual(["Studio: moss-mount: refused: the point isn't the folder the engine made"]);
    // The session's end before a mount: nothing marked either.
    await c.sandboxFor(call);
    c.end("the session stopped");
    await Bun.sleep(1);
    expect(failed).toHaveLength(1);
  });

  test("no live point, or not Linux: the session's own settings, untouched but for the one thing the runtime requires of an answer (it keeps the command in the sandbox)", async () => {
    const f = fakeLink({ mounted: true });
    expect(await commandSandboxFor(deps({ link: f.make }), { id: "b", scratch: "/s" }, base).sandboxFor(call)).toEqual(inSandbox(base()));
    expect(await commandSandboxFor(deps({ os: "macos", points: [{ computer: "Studio", point: "/s/home/Studio", expect: "1:2,1:3,1:4" }], link: f.make }), { id: "b", scratch: "/s" }, base).sandboxFor(call)).toEqual(inSandbox(base()));
    expect(f.count()).toBe(0);
  });

  test("a mount that never comes: that environment's place is unavailable, with the launcher's reason", async () => {
    const failed: string[] = [];
    const f = fakeLink({ mounted: false, why: "bwrap: setting up uid map: Permission denied" });
    await commandSandboxFor(deps({ points: [{ computer: "Studio", point: "/s/home/Studio", expect: "1:2,1:3,1:4" }], link: f.make, failed }), { id: "b", scratch: "/s" }, base).sandboxFor(call);
    await Bun.sleep(1);
    expect(failed).toEqual(["Studio: bwrap: setting up uid map: Permission denied"]);
  });

  test("the grants settled for this call are taken for it, by its id and very command text, on every OS", async () => {
    const taken: string[] = [];
    for (const os of ["linux", "macos"] as const) {
      const d = { ...deps({ os, link: fakeLink({ mounted: true }).make }), writes: { take: (s: string, id: string | undefined, c: string) => { taken.push(`${os} ${s} ${id} ${c}`); return []; } } };
      await commandSandboxFor(d, { id: "b_luna", scratch: "/s" }, base).sandboxFor(call);
    }
    expect(taken).toEqual([`linux b_luna toolu_x ${call.command}`, `macos b_luna toolu_x ${call.command}`]);
  });

  // The coordinator's row: a bot's main session holds a grant for F; its side thread's command, running at the same
  // time on the same (shared) mount, is refused under F by its OWN profile. Today every profile denies the scratch's
  // home/ (writes are off until the per-command exception lands); when it lands, only the granting call's settings may
  // differ, and this row must still hold for the side thread.
  test("a side thread's command never gets the main session's grant in its profile", async () => {
    const scratch = "/m/scratch/luna";
    const deny = [`/m/scratch/*/home`, `/m/scratch/_/*/home`, `${scratch}/home`];
    const baseFor = () => ({ enabled: true, filesystem: { allowWrite: [scratch], denyWrite: deny, denyRead: [] } });
    const grants = new Map<string, string>([["b_luna", "home/Studio/proj"]]);
    const writes = { take: (s: string) => (grants.has(s) ? [{ computer: "Studio", folder: grants.get(s)! }] : []) };
    const main = await commandSandboxFor({ ...deps({ os: "macos", link: fakeLink({ mounted: true }).make }), writes }, { id: "b_luna", scratch }, baseFor).sandboxFor(call);
    const side = await commandSandboxFor({ ...deps({ os: "macos", link: fakeLink({ mounted: true }).make }), writes }, { id: "s_side", scratch }, baseFor).sandboxFor(call);
    for (const d of deny) expect(side.filesystem!.denyWrite).toContain(d);
    expect(main.filesystem!.denyWrite).toEqual(deny); // macOS: until the exception lands there, the granting call is denied too
    // Linux on a runtime that re-opens: the granting call alone gets the point; the side thread's stays as drawn.
    const points = [{ computer: "Studio", point: `${scratch}/home/Studio`, expect: "1:2,1:3,1:4" }];
    const linux = (id: string) => commandSandboxFor({ ...deps({ points, link: fakeLink({ mounted: true }).make }), writes, runtime: MOUNT_WRITES_RUNTIME_MIN, exists: () => true }, { id, scratch }, baseFor).sandboxFor(call);
    const lMain = await linux("b_luna"), lSide = await linux("s_side");
    expect(lMain.filesystem!.allowWrite).toContain(`${scratch}/home/Studio`);
    expect(lSide.filesystem).toEqual(baseFor().filesystem);
  });

  test("a link that can't be made: the command runs without that mount, and the place says why", async () => {
    const failed: string[] = [];
    const broken = (async () => { throw new Error("socketpair failed"); }) as unknown as NonNullable<CommandSandboxDeps["link"]>;
    const s = await commandSandboxFor(deps({ points: [{ computer: "Studio", point: "/s/home/Studio", expect: "1:2,1:3,1:4" }], link: broken, failed }), { id: "b", scratch: "/s" }, base).sandboxFor(call);
    expect(s).toEqual(inSandbox(base()));
    expect(failed[0]).toContain("couldn't be made (socketpair failed)");
  });
});

// (B) A link that dies while its command runs (after its mount came): told ONCE per drop; a normal end and a link the
// engine ended at the spawn's end are not drops; a fresh mount re-arms the line.
describe("a live folder that drops mid-command", () => {
  test("told once per drop, never for a normal end (the launcher's own close) or the spawn's end; a fresh mount re-arms it", async () => {
    const told: string[] = [];
    const closers: ((why: string) => void)[] = [];
    const make = (async (a: { computer: string; point: string }) => {
      let close!: (why: string) => void;
      const closed = new Promise<string>((r) => { close = r; });
      closers.push(close);
      const l: FormALink = { mountId: "m", computer: a.computer, point: a.point, stage: { argv: ["/x"], fds: [1, 2], ready: true }, mounted: Promise.resolve(true), closed, failure: () => undefined, end: (r) => close(r) };
      return l;
    }) as unknown as NonNullable<CommandSandboxDeps["link"]>;
    const c = commandSandboxFor(deps({ points: [{ computer: "Studio", point: "/s/home/Studio", expect: "1:2,1:3,1:4" }], link: make, told }), { id: "b", scratch: "/s" }, base);
    const tick = () => Bun.sleep(5);
    // 1: a normal end (the launcher's end closed), then the runtime's end: nothing.
    const a1 = await c.sandboxFor(call); await tick();
    closers[0]!(LAUNCHER_LINK_CLOSED); c.ended(a1); await tick();
    expect(told).toEqual([]);
    // 2: the spawn's end ends the link itself: nothing.
    const a2 = await c.sandboxFor(call); await tick();
    c.ended(a2); await tick();
    expect(told).toEqual([]);
    // 3 and 4: the link dies mid-command twice in a row (no fresh mount between the tellings): one line.
    await c.sandboxFor(call); await tick();
    closers[2]!("the helper sent what isn't JSON"); await tick();
    expect(told).toEqual([liveFolderDroppedLine("Studio", "the helper sent what isn't JSON")]);
    // A fresh mount came for the next command, and it drops too: told again.
    await c.sandboxFor(call); await tick();
    closers[3]!("a deadline passed"); await tick();
    expect(told.length).toBe(2);
    expect(told[1]).toContain("dropped while that command ran (a deadline passed)");
  });
});

// CONDITION 25 on Linux: writes through a live folder, per command, by the runtime's `allowWriteWithin` (0.0.102).
describe("writes through a live folder (one granted command)", () => {
  const scratch = "/m/scratch/luna";
  const own = `${scratch}/home`;
  const deny = [`/m/scratch/*/home`, `/m/scratch/_/*/home`, own, `/m/scratch/sol/home`, `${scratch}/**/*.git/hooks`];
  const drawn = () => ({ enabled: true, filesystem: { allowWrite: [scratch, "/m/scratch/sol", "/m/scratch/_"], denyWrite: deny, denyRead: [] } });
  const points = [{ computer: "Studio", point: `${own}/Studio`, expect: "1:2,1:3,1:4" }, { computer: "Laptop", point: `${own}/Laptop`, expect: "1:2,1:3,1:5" }];
  const grantOn = (...computers: string[]) => ({ take: () => computers.map((computer) => ({ computer })) });
  const make = (o: { runtime: string; computers: string[]; exists?: (p: string) => boolean; told?: string[]; scratch?: string }) =>
    commandSandboxFor({ ...deps({ points, link: fakeLink({ mounted: true }).make, ...(o.told ? { told: o.told } : {}) }), writes: grantOn(...o.computers), runtime: o.runtime, exists: o.exists ?? (() => true) }, { id: "b_luna", scratch: o.scratch ?? scratch }, drawn);
  type Within = { allowWriteWithin?: string[] };

  test("0.0.102: the granted point re-opened inside the session's OWN home/ by its literal deny (named), the pattern matching it dropped; the botless pattern, another scratch's literal and every other deny kept; the point without a grant untouched", async () => {
    const told: string[] = [];
    const a = await make({ runtime: MOUNT_WRITES_RUNTIME_MIN, computers: ["Studio"], told }).sandboxFor(call);
    const fs = a.filesystem as NonNullable<typeof a.filesystem> & Within;
    expect(fs.allowWrite).toContain(`${own}/Studio`);
    expect(fs.allowWrite).not.toContain(`${own}/Laptop`);
    expect(fs.allowWriteWithin).toEqual([own]);
    expect(fs.denyWrite).not.toContain("/m/scratch/*/home");
    for (const d of ["/m/scratch/_/*/home", own, "/m/scratch/sol/home", `${scratch}/**/*.git/hooks`]) expect(fs.denyWrite).toContain(d);
    expect(told).toEqual([]);
    // The answer is a fresh object: the session's drawn settings are untouched.
    expect(drawn().filesystem.denyWrite).toEqual(deny);
  });

  test("a command WITHOUT a grant gets none of it: the drawn settings as they are", async () => {
    const a = await make({ runtime: MOUNT_WRITES_RUNTIME_MIN, computers: [] }).sandboxFor(call);
    expect(a.filesystem).toEqual(drawn().filesystem);
    expect((a.filesystem as Within).allowWriteWithin).toBeUndefined();
  });

  test("below 0.0.102 a granted command's live folder stays read-only and the bot is TOLD so (once per session and environment), never a bare EROFS", async () => {
    const told: string[] = [];
    const c = make({ runtime: "0.0.101", computers: ["Studio"], told });
    const a = await c.sandboxFor(call);
    await c.sandboxFor(call);
    expect(a.filesystem).toEqual(drawn().filesystem);
    expect(told).toEqual([writeClosedLine("Studio", "runtime")]);
    expect(told[0]).toContain("home/Studio was read-only to this command");
  });

  test("a deny of the person's or the policy's around the point (any plain deny but the own home/ literal): never named, the point stays closed, and the bot is told in neutral words (the engine cannot know whose deny it is from its own draw)", async () => {
    const told: string[] = [];
    const theirs = () => ({ enabled: true, filesystem: { ...drawn().filesystem, denyWrite: [...deny, scratch] } });
    const c = commandSandboxFor({ ...deps({ points, link: fakeLink({ mounted: true }).make, told }), writes: grantOn("Studio"), runtime: MOUNT_WRITES_RUNTIME_MIN, exists: () => true }, { id: "b_luna", scratch }, theirs);
    const a = await c.sandboxFor(call);
    expect(a.filesystem!.allowWrite).not.toContain(`${own}/Studio`);
    expect((a.filesystem as Within).allowWriteWithin).toBeUndefined();
    expect(a.filesystem!.denyWrite).toContain(scratch);
    expect(told).toEqual([writeClosedLine("Studio", "deny-around")]);
    // No cause is named from the engine's own draw: not the person's settings, not a permission rule, not the policy.
    expect(told[0]).toContain("a deny around this folder keeps it read-only");
    expect(told[0]).not.toMatch(/your settings|of yours|permission rule|managed policy/);
  });

  test("a point that isn't there when the command starts: not named, and the bot is told by the code `missing`", async () => {
    const told: string[] = [];
    const a = await make({ runtime: MOUNT_WRITES_RUNTIME_MIN, computers: ["Studio"], exists: () => false, told }).sandboxFor(call);
    expect(a.filesystem!.allowWrite).not.toContain(`${own}/Studio`);
    expect(told).toEqual([writeClosedLine("Studio", "missing")]);
  });

  test("a botless session's scratch (its own home/ is matched by the botless pattern, which guards scratch/_ for every bot): never re-opened, told", async () => {
    const told: string[] = [];
    const botless = "/m/scratch/_/s_1";
    const c = commandSandboxFor({ ...deps({ points: [{ computer: "Studio", point: `${botless}/home/Studio`, expect: "1:2,1:3,1:4" }], link: fakeLink({ mounted: true }).make, told }), writes: grantOn("Studio"), runtime: MOUNT_WRITES_RUNTIME_MIN, exists: () => true }, { id: "s_1", scratch: botless }, drawn);
    const a = await c.sandboxFor(call);
    expect(a.filesystem).toEqual(drawn().filesystem);
    expect(told).toEqual([writeClosedLine("Studio", "pattern")]);
  });

  test("the runtime's structured report, when it hands one (not 0.0.102): read BY CODE for the answer's own re-opened points; anything malformed or not ours is ignored", async () => {
    const told: string[] = [];
    const c = make({ runtime: MOUNT_WRITES_RUNTIME_MIN, computers: ["Studio"], told });
    const a = await c.sandboxFor(call);
    c.ended(a, { writeNotReopened: [{ path: "/elsewhere", code: "floor", reason: "x" }, { path: `${own}/Studio`, code: "nonsense" }, null, { path: `${own}/Studio`, code: "floor", reason: "the free text is never read" }] });
    expect(told).toEqual([writeClosedLine("Studio", "floor")]);
    expect(writeNotReopenedOf("garbage")).toEqual([]);
    expect(writeNotReopenedOf({ writeNotReopened: Array.from({ length: 500 }, () => ({ path: "/p", code: "link" })) }).length).toBe(64);
  });

  // The coordinator's row: `unnamed-deny` and `pattern` must be impossible for MOSS's OWN answer over the settings as the
  // daemon really draws them, so a future change to the drawn denies fails here instead of closing a mount silently.
  // And another scratch's home/ stays write-denied by its literal path once the pattern is dropped.
  test("over the REAL drawn settings (open access, another bot's and a botless scratch there): no pattern deny matches the point or a folder above it, every plain deny around it is named, and every other scratch's home/ keeps a literal deny", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "writes-through-")));
    try {
      const userHome = join(root, "person"), mossHome = join(root, "moss");
      mkdirSync(userHome, { recursive: true });
      const paths = botPaths(mossHome, "luna");
      for (const d of [paths.scratch, join(mossHome, "scratch", "sol"), join(mossHome, "scratch", "_", "s_1")]) mkdirSync(d, { recursive: true });
      const point = join(paths.scratch, "home", "Studio");
      const fence = new MossFence({ home: userHome, mossHome, temp: join(root, "fence-temp"), bots: ["luna", "sol"] });
      for (const level of ["ask-risky", "accept-edits", "automatic"] as const) {
        const settings = botSandboxSettings(fence.forCaller({ kind: "session", sessionId: "b_luna", sessionKind: "bot", bot: "luna" }).policy(), { mossHome, userHome, level, ownFolders: [paths.scratch, paths.root], os: "linux" });
        const w = withWritesThrough(settings.filesystem ?? {}, { scratch: paths.scratch, points: [{ computer: "Studio", point }], exists: () => true });
        expect(w.closed).toEqual([]);
        const fs = w.fs;
        expect(fs.allowWrite).toContain(point);
        const plain = (fs.denyWrite ?? []).filter((d) => !/[*?[]/.test(d));
        // The one plain deny MOSS draws around a point is the own home/ literal, and it is named: nothing unnamed is left.
        const around = plain.filter((d) => point.startsWith(`${d}/`));
        expect(around).toEqual([join(paths.scratch, "home")]);
        expect(fs.allowWriteWithin).toEqual([join(paths.scratch, "home")]);
        // No pattern matches the point or a folder above it inside the scratch folder.
        const patterns = (fs.denyWrite ?? []).filter((d) => /[*?[]/.test(d));
        expect(patterns).not.toContain(mountHomePatterns(mossHome, "linux")[0]!);
        for (const other of [join(mossHome, "scratch", "sol", "home"), join(mossHome, "scratch", "_", "s_1", "home")]) expect(fs.denyWrite).toContain(other);
        expect(fs.denyWrite).toContain(mountHomePatterns(mossHome, "linux")[1]!);
        // No other scratch's home/ lies under a write root of this answer without a deny of its own.
        for (const other of [join(mossHome, "scratch", "sol", "home"), join(mossHome, "scratch", "_", "s_1", "home")]) {
          if ((fs.allowWrite ?? []).some((r) => other.startsWith(`${r}/`))) expect(plain).toContain(other);
        }
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  // The same check for a BOTLESS caller (a coding session: its caller is `sessionKind: "coding"`, no own scratch in its policy, no
  // open access). 0.0.102 closes a write root that lies under a plain deny above every root, unless the host names that deny, so
  // what must hold of the drawn settings is: none of the session's write roots (the settings' own and the folders the runtime
  // writes whatever they say) lies under a plain deny; the one of those that does (its `scratch/_/<id>`, under the plain deny of
  // `scratch/`) is no write root of the drawn settings, and the engine never re-opens a point there.
  test("a BOTLESS caller over the REAL drawn settings: none of its write roots lies under a plain deny, its scratch/_/<id> (which does) is no drawn root and never re-opened, and every scratch's home/ under a write root has a deny", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "writes-through-botless-")));
    try {
      // MOSS's home lies inside the person's, as it does on a computer: a write root of the whole home must not hold it.
      const userHome = join(root, "person"), mossHome = join(userHome, ".moss");
      mkdirSync(userHome, { recursive: true });
      const own = join(mossHome, "scratch", "_", "c1"), outputs = join(mossHome, "outputs", "c1");
      const homes = [join(mossHome, "scratch", "luna", "home"), join(mossHome, "scratch", "sol", "home"), join(mossHome, "scratch", "_", "s_1", "home"), join(own, "home")];
      for (const d of [join(mossHome, "scratch", "luna"), join(mossHome, "scratch", "sol"), join(mossHome, "scratch", "_", "s_1"), own, outputs]) mkdirSync(d, { recursive: true });
      const point = join(own, "home", "Studio");
      const fence = new MossFence({ home: userHome, mossHome, temp: join(root, "fence-temp"), bots: ["luna", "sol"] });
      const caller = { kind: "session", sessionId: "c1", sessionKind: "coding" } as Caller;
      const policy = fence.forCaller(caller).policy();
      // A coding session owns no scratch in its policy and has no open access.
      expect(policy.ownScratch).toBeUndefined();
      expect(policy.botAccess).toBeUndefined();
      const botlessRoot = join(mossHome, "scratch", "_");
      const drawn = [
        sandboxSettingsOf({ ...policy, allowWrite: [...policy.allowWrite, botlessRoot] }, mossHome).filesystem ?? {},
        ...(["ask-risky", "accept-edits", "automatic"] as const).map((level) => botSandboxSettings(policy, { mossHome, userHome, level, grantedWrite: [botlessRoot], ownFolders: [own, outputs], os: "linux" }).filesystem ?? {}),
      ];
      let roots = 0;
      for (const settings of drawn) {
        const w = withWritesThrough(settings, { scratch: own, points: [{ computer: "Studio", point }], exists: () => true });
        // Never re-opened (the engine says so before it reads the settings; the botless pattern is drawn and stays).
        expect(w.closed).toEqual([{ computer: "Studio", code: "pattern" }]);
        expect(w.fs.allowWrite ?? []).not.toContain(point);
        expect((w.fs as Within).allowWriteWithin).toBeUndefined();
        expect(settings.denyWrite).toContain(mountHomePatterns(mossHome, "linux")[1]!);
        const denies = settings.denyWrite ?? [];
        const plain = denies.filter((d) => !/[*?[]/.test(d));
        // No write root of the drawn settings lies under a deny (a deny wins in the runtime: such a root would write nothing),
        // and the folder the runtime writes whatever the settings say (`outputs/<session>`) lies under no plain deny.
        for (const r of [...(settings.allowWrite ?? []), outputs]) { roots++; expect(rootCovered(r, denies, "linux")).toBe(false); }
        // `scratch/_/<id>` lies under a plain deny (`scratch/`), so it is no drawn write root: it is what the engine never re-opens.
        expect(plain.some((d) => own.startsWith(`${d}/`))).toBe(true);
        expect(settings.allowWrite ?? []).not.toContain(own);
        expect(settings.allowWrite ?? []).not.toContain(botlessRoot);
        // Every scratch's home/ under a write root has a deny of its own, by pattern or by literal path.
        for (const h of homes) {
          if ((settings.allowWrite ?? []).some((r) => h === r || h.startsWith(`${r}/`))) {
            expect(denies.some((d) => (/[*?[]/.test(d) ? denyRegex(d, "linux").test(h) : d === h || h.startsWith(`${d}/`)))).toBe(true);
          }
        }
      }
      expect(roots).toBeGreaterThan(0);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe("a command's answer and the session's local ports (the launcher the session carries is never dropped)", () => {
  const NET = { argv: ["/usr/bin/nsenter", "--user=/proc/self/fd/{fd:0}", "--net=/proc/self/fd/{fd:1}", "--preserve-credentials"], fds: [1000, 1001] };
  const withPorts = () => ({ ...base(), launcher: { outer: [NET], bwrap: "/usr/bin/bwrap", networkNamespace: "joined" } });
  const point = [{ computer: "Studio", point: "/s/home/Studio", expect: "1:2,1:3,1:4" }];
  // Two real files stand for the session's two descriptors: a copy is the file opened again, and its identity is what the engine recorded.
  const dir = mkdtempSync(join(tmpdir(), "moss-ports-copy-"));
  const files = [join(dir, "user"), join(dir, "net"), join(dir, "other")];
  for (const f of files) writeFileSync(f, "x");
  const idOf = (f: string) => { const st = statSync(f); return { dev: st.dev, ino: st.ino }; };
  const facts = { identities: [idOf(files[0]!), idOf(files[1]!)] };
  const dups: number[] = [];
  /** A copy of session descriptor 7 or 8 (the user and the network file); `reuse` says a number was reused by ANOTHER file. */
  const dupOf = (reuse = false) => (fd: number): number => { const c = openSync(files[reuse ? 2 : fd === 1000 ? 0 : 1]!, "r"); dups.push(c); return c; };
  const closed = (fd: number): boolean => { try { fstatSync(fd); return false; } catch { return true; } };
  const settle = (): void => { for (const c of dups.splice(0)) { try { closeSync(c); } catch { /* closed */ } } };
  beforeEach(settle);

  test("(a) a command with a live mount AND local ports gets BOTH outer stages, the network stage first, with descriptors of its own, and `joined`", async () => {
    const f = fakeLink({ mounted: true });
    const c = commandSandboxFor({ ...deps({ points: point, link: f.make }), dupFd: dupOf() }, { id: "b_luna", scratch: "/s" }, withPorts as never, facts);
    const a = await c.sandboxFor(call);
    console.log(`[local-ports] mount + local ports, the answer's launcher: ${JSON.stringify(a.launcher)}`);
    expect(a.launcher!.networkNamespace).toBe("joined");
    expect(a.launcher!.fdsOwned).toBe(true);
    expect(a.launcher!.bwrap).toBe("/usr/bin/bwrap");
    expect(a.launcher!.outer!.length).toBe(2);
    expect(a.launcher!.outer![0]!.argv[0]).toBe("/usr/bin/nsenter");
    expect(a.launcher!.outer![1]!.argv[0]).toBe("/usr/lib/moss/moss-mount");
    // The command's copies, never the session's own numbers (the runtime closes every stage descriptor of an owned launcher after the spawn).
    const copies = a.launcher!.outer![0]!.fds!;
    expect(copies.length).toBe(2);
    expect(copies).not.toContain(1000); expect(copies).not.toContain(1001);
    expect(a.launcher!.outer![0]!.argv).toEqual(NET.argv);
    // Another command gets other copies.
    const b = await c.sandboxFor({ ...call, attempt: 1 });
    expect(b.launcher!.outer![0]!.fds).not.toEqual(copies);
    c.end("over"); settle();
  });

  test("(b) a command without a live mount keeps the session's launcher exactly as it is: its stage, its numbers, `joined`, host-owned", async () => {
    const c = commandSandboxFor({ ...deps({ points: [], link: fakeLink({ mounted: true }).make }), dupFd: dupOf() }, { id: "b_luna", scratch: "/s" }, withPorts as never, facts);
    const a = await c.sandboxFor(call);
    expect(a.launcher).toEqual(withPorts().launcher as never);
    expect(a.launcher!.fdsOwned).toBeUndefined();
    expect(dups).toEqual([]);
    // A mount that could not be made counts as none.
    const failing = commandSandboxFor({ ...deps({ points: [{ computer: "Studio", point: "/s/home/Studio" }], link: fakeLink({ mounted: true }).make }), dupFd: dupOf() }, { id: "b_luna", scratch: "/s" }, withPorts as never, facts);
    expect((await failing.sandboxFor(call)).launcher).toEqual(withPorts().launcher as never);
  });

  test("(c) the mount's launcher alone, when the session has none (another OS, an older runtime, no nsenter): exactly as before, no `networkNamespace`", async () => {
    const c = commandSandboxFor({ ...deps({ points: point, link: fakeLink({ mounted: true }).make }), dupFd: dupOf() }, { id: "b_luna", scratch: "/s" }, base as never);
    const a = await c.sandboxFor(call);
    expect(a.launcher).toEqual({ outer: [expect.objectContaining({ argv: expect.arrayContaining(["/usr/lib/moss/moss-mount"]) })], bwrap: "/usr/bin/bwrap", fdsOwned: true } as never);
    expect("networkNamespace" in a.launcher!).toBe(false);
    expect(dups).toEqual([]);
    c.end("over");
  });

  test("a session network stage that can't be given to the command (another bubblewrap path, no copy, a number reused by another file, no identities, more than one stage): the command keeps its mount alone and no `joined`; the copies it made are closed; said once", async () => {
    const mountOnly = (a: { launcher?: { outer?: { argv: string[] }[]; networkNamespace?: string } }) => {
      expect("networkNamespace" in a.launcher!).toBe(false);
      expect(a.launcher!.outer!.map((x) => x.argv[0])).toEqual(["/usr/lib/moss/moss-mount"]);
    };
    const run = async (launcher: () => object, dupFd: (fd: number) => number, withFacts: boolean) => {
      const said: string[] = [];
      const c = commandSandboxFor({ ...deps({ points: point, link: fakeLink({ mounted: true }).make }), dupFd, log: (l) => said.push(l) }, { id: "b_luna", scratch: "/s" }, launcher as never, withFacts ? facts : undefined);
      const a1 = await c.sandboxFor(call), a2 = await c.sandboxFor({ ...call, attempt: 1 });
      mountOnly(a1 as never); mountOnly(a2 as never);
      c.end("over");
      return said;
    };
    const otherBwrap = () => ({ ...base(), launcher: { outer: [NET], bwrap: "/opt/bwrap", networkNamespace: "joined" } });
    expect((await run(otherBwrap, dupOf(), true)).length).toBe(1);
    expect((await run(withPorts, () => { throw new Error("EMFILE"); }, true)).length).toBe(1);
    expect((await run(withPorts, dupOf(), false)).length).toBe(1);
    const two = () => ({ ...base(), launcher: { outer: [NET, { argv: ["/usr/bin/other"], fds: [9] }], bwrap: "/usr/bin/bwrap", networkNamespace: "joined" } });
    const said2 = await run(two, dupOf(), true);
    expect(said2.length).toBe(1);
    expect(said2[0]).toContain("2 outer stage(s)");
    // A number reused by ANOTHER file between the draw and the copy: the copy is refused and closed, not handed over.
    dups.length = 0;
    const said3 = await run(withPorts, dupOf(true), true);
    console.log(`[local-ports] a descriptor number reused by another file between the draw and the copy: ${said3[0]}`);
    expect(said3.length).toBe(1);
    expect(said3[0]).toContain("no longer the file the engine opened");
    expect(dups.length).toBeGreaterThan(0);
    for (const c of dups) expect(closed(c)).toBe(true);
    // Copies made before the second one failed are closed too.
    dups.length = 0;
    let n = 0;
    const flaky = (fd: number): number => { if (++n % 2 === 0) throw new Error("EMFILE"); const c = openSync(files[0]!, "r"); dups.push(c); return c; };
    await run(withPorts, flaky, true);
    expect(dups.length).toBeGreaterThan(0);
    for (const c of dups) expect(closed(c)).toBe(true);
    settle();
  });

  test("with the Linux mount switch on, the daemon's hook builds the same answer over the REAL drawn settings plus the session's launcher", async () => {
    setMountSwitchForTest({ linux: true });
    try {
      // The drawn settings below are the real builder's.
      const drawn = () => ({ ...botSandboxSettings({ allowWrite: ["/s"], denyWrite: [], denyRead: [], closedDoors: [], blockedAddresses: [], network: "none" } as never, { mossHome: "/m", userHome: "/u", level: "ask-risky", os: "linux", ownFolders: ["/s"], pathFolders: [] } as never), launcher: withPorts().launcher });
      const hook = commandSandboxHook({ os: "linux", support: () => ({ scope: "command" as const }), deps: { ...deps({ points: point, link: fakeLink({ mounted: true }).make }), dupFd: dupOf() }, runtime: PER_COMMAND_RUNTIME_MIN });
      const c = hook({ id: "b_luna", scratch: "/s" }, drawn as never, facts)!;
      const a = await c.sandboxFor(call);
      expect(a.launcher!.networkNamespace).toBe("joined");
      expect(a.launcher!.outer!.map((x) => x.argv[0])).toEqual(["/usr/bin/nsenter", "/usr/lib/moss/moss-mount"]);
      c.end("over");
    } finally { setMountSwitchForTest(undefined); }
  });
});
