// One command's sandbox (src/mount/command-sandbox.ts, lane XC's engine slice 2), the engine's side of the runtime's
// per-command callback: on Linux one outer launcher stage per live point, fresh for every call, with the runtime's
// bubblewrap path; the session's own settings otherwise; nothing taken from the call's (untrusted) fields; a mount that
// never comes makes the place unavailable.
import { describe, expect, test } from "bun:test";
import type { FormALink } from "../../src/mount/form-a";
import { commandSandboxFor, commandSandboxHook, PER_COMMAND_RUNTIME_MIN, type CommandSandboxDeps } from "../../src/mount/command-sandbox";
import { REQUIRED_WINTER_AGENT_SDK, versionAtLeast } from "../../src/runtime-sdk/versions";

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

function deps(o: { os?: "linux" | "macos"; points?: { computer: string; point: string; expect?: string }[]; link: NonNullable<CommandSandboxDeps["link"]>; failed?: string[] }): CommandSandboxDeps {
  return {
    os: o.os ?? "linux",
    mounts: { attach: () => {}, prepare: async () => o.points ?? [], commandFailed: (_s, c, why) => { o.failed?.push(`${c}: ${why}`); } },
    linux: { mossMount: "/usr/lib/moss/moss-mount", bwrap: "/usr/bin/bwrap" },
    requests: () => async () => ({}), writable: () => false, fds: { socketpair: () => [0, 0], pipeHolding: () => 0, close: () => {} }, link: o.link,
  };
}

const base = () => ({ enabled: true, filesystem: { allowWrite: ["/s"], denyWrite: [], denyRead: [] } });

describe("one command's sandbox", () => {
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

  test("no live point, or not Linux: the session's own settings, untouched", async () => {
    const f = fakeLink({ mounted: true });
    expect(await commandSandboxFor(deps({ link: f.make }), { id: "b", scratch: "/s" }, base).sandboxFor(call)).toEqual(base());
    expect(await commandSandboxFor(deps({ os: "macos", points: [{ computer: "Studio", point: "/s/home/Studio", expect: "1:2,1:3,1:4" }], link: f.make }), { id: "b", scratch: "/s" }, base).sandboxFor(call)).toEqual(base());
    expect(f.count()).toBe(0);
  });

  test("a mount that never comes: that computer's place is unavailable, with the launcher's reason", async () => {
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
    const writes = { take: (s: string) => (grants.has(s) ? [{ folder: grants.get(s)! }] : []) };
    const main = await commandSandboxFor({ ...deps({ os: "macos", link: fakeLink({ mounted: true }).make }), writes }, { id: "b_luna", scratch }, baseFor).sandboxFor(call);
    const side = await commandSandboxFor({ ...deps({ os: "macos", link: fakeLink({ mounted: true }).make }), writes }, { id: "s_side", scratch }, baseFor).sandboxFor(call);
    for (const d of deny) expect(side.filesystem!.denyWrite).toContain(d);
    expect(main.filesystem!.denyWrite).toEqual(deny); // until the exception lands: the granting call is denied too
  });

  test("a link that can't be made: the command runs without that mount, and the place says why", async () => {
    const failed: string[] = [];
    const broken = (async () => { throw new Error("socketpair failed"); }) as unknown as NonNullable<CommandSandboxDeps["link"]>;
    const s = await commandSandboxFor(deps({ points: [{ computer: "Studio", point: "/s/home/Studio", expect: "1:2,1:3,1:4" }], link: broken, failed }), { id: "b", scratch: "/s" }, base).sandboxFor(call);
    expect(s).toEqual(base());
    expect(failed[0]).toContain("couldn't be made (socketpair failed)");
  });
});
