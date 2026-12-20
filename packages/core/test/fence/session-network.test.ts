// A bot session's private network namespace (`fence/session-network.ts`), with a fake holder: one namespace per session and
// the same one at each open, the launcher the runtime is given, a failure kept out of the table, and the end of a session.
import { describe, expect, test } from "bun:test";
import { chmodSync, fstatSync, mkdtempSync, openSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { descendantOf, networkStageArgv, QUARANTINE_PAIRS, SessionNetworks, type HolderProcess } from "../../src/fence/session-network";
import { LOCAL_PORTS_RUNTIME_MIN, NETWORK_NAMESPACE_RUNTIME_MIN, runtimeAtLeast } from "../../src/runtime-sdk/versions";

/** A fake computer: each holder is engine child 4000+n whose shell is a grandchild; `parents` is its process table; every namespace has its own inode unless told. */
function fake(over: { fail?: () => boolean; probe?: () => string | undefined; printed?: (n: number) => number; inode?: (n: number) => number } = {}) {
  const log: string[] = [], started: string[] = [], killed: string[] = [], closed: number[] = [];
  const parents = new Map<number, number>([[100, 1]]); // the engine, pid 100
  let n = 0;
  const nets = new SessionNetworks({
    bwrap: "/usr/bin/bwrap", quarantine: () => true, nsenter: "/usr/bin/nsenter", readlink: "/usr/bin/readlink", sh: "/bin/sh", log: (l) => log.push(l),
    self: { pid: 100, netIno: 7 },
    parentOf: (p) => parents.get(p),
    startHolder: (): HolderProcess => {
      const k = ++n, outer = 4000 + k, inner = 5000 + k, shell = 6000 + k;
      parents.set(outer, 100); parents.set(inner, outer); parents.set(shell, inner);
      started.push(String(k));
      return { pid: outer, ready: async () => { if (over.fail?.()) throw new Error("the holder ended before it was ready"); return over.printed?.(k) ?? shell; }, kill: () => killed.push(String(k)) };
    },
    openNamespaces: (p) => ({ user: p * 10, net: p * 10 + 1, name: `net:[${over.inode?.(p) ?? p}]`, ino: over.inode?.(p) ?? p, userIdentity: { dev: 1, ino: p * 10 }, netIdentity: { dev: 1, ino: p * 10 + 1 } }),
    probe: async () => over.probe?.(),
  });
  return { nets, log, started, killed, closed, parents };
}

describe("a session's network namespace", () => {
  test("one holder per session, the same one at each open; the launcher is nsenter before bubblewrap, both namespaces by descriptor, 'joined'", async () => {
    const f = fake();
    const a = await f.nets.open("s1");
    const again = await f.nets.open("s1");
    const b = await f.nets.open("s2");
    expect(again).toBe(a);
    expect(b?.namespace).not.toBe(a?.namespace);
    expect(f.started.length).toBe(2);
    expect(a?.launcher.outer[0].fds).toEqual([60010, 60011]);
    expect(a?.launcher.bwrap).toBe("/usr/bin/bwrap");
    expect(a?.launcher.networkNamespace).toBe("joined");
    // The stage: the shell checks what the two descriptors are, then joins through them; the inodes are the engine's own, recorded at the open.
    expect(a?.launcher.outer[0].argv).toEqual(networkStageArgv({ sh: "/bin/sh", readlink: "/usr/bin/readlink", nsenter: "/usr/bin/nsenter", userIno: 60010, netIno: 60011 }));
    expect(a?.launcher.outer[0].argv.slice(0, 2)).toEqual(["/bin/sh", "-c"]);
    expect(a?.launcher.outer[0].argv[2]).toContain("'user:[60010]'");
    expect(a?.launcher.outer[0].argv[2]).toContain("'net:[60011]'");
  });
  test("the stage: it joins through the very descriptors it checked, and refuses (exit 125, nothing run) when they are not the namespaces the engine recorded, or when `--` does not follow", async () => {
    const dir = mkdtempSync(join(tmpdir(), "moss-stage-"));
    try {
      // Stand-ins: `readlink` answers what each descriptor "is" (from a file per path), and `nsenter` just reports that it ran with its arguments.
      const readlink = join(dir, "readlink"), nsenter = join(dir, "nsenter"), ran = join(dir, "ran");
      writeFileSync(readlink, `#!/bin/sh\ncat "${dir}/$(basename "$1")"\n`); chmodSync(readlink, 0o755);
      writeFileSync(nsenter, `#!/bin/sh\necho "$@" > "${ran}"\n`); chmodSync(nsenter, 0o755);
      const stage = (u: number, n: number) => networkStageArgv({ sh: "/bin/sh", readlink, nsenter, userIno: u, netIno: n }).map((a) => a.replace(/\{fd:0\}/g, "3").replace(/\{fd:1\}/g, "4"));
      const run = (argv: string[], tail: string[]) => Bun.spawnSync([...argv, ...tail]);
      writeFileSync(join(dir, "3"), "user:[11]"); writeFileSync(join(dir, "4"), "net:[22]");
      const ok = run(stage(11, 22), ["--", "bwrap", "--ro-bind", "/", "/"]);
      expect(ok.exitCode).toBe(0);
      expect(await Bun.file(ran).text()).toBe("--user=/proc/self/fd/3 --net=/proc/self/fd/4 --preserve-credentials -- bwrap --ro-bind / /\n");
      rmSync(ran);
      // Another session's namespaces under the same numbers: refused before anything is joined.
      writeFileSync(join(dir, "4"), "net:[99]");
      const wrongNet = run(stage(11, 22), ["--", "bwrap"]);
      writeFileSync(join(dir, "4"), "net:[22]"); writeFileSync(join(dir, "3"), "user:[99]");
      const wrongUser = run(stage(11, 22), ["--", "bwrap"]);
      writeFileSync(join(dir, "3"), "user:[11]");
      const noDashes = run(stage(11, 22), ["bwrap"]);
      console.log(`[local-ports] the stage with another namespace's descriptor under the session's number: net ${wrongNet.exitCode}, user ${wrongUser.exitCode}; without --: ${noDashes.exitCode}; nsenter ran: ${require("node:fs").existsSync(ran)}`);
      expect([wrongNet.exitCode, wrongUser.exitCode, noDashes.exitCode]).toEqual([125, 125, 125]);
      expect(require("node:fs").existsSync(ran)).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test("a stage is never built from an inode that is not a number", () => {
    for (const bad of [Number.NaN, 0, -1, 1.5, Number.POSITIVE_INFINITY]) expect(() => networkStageArgv({ sh: "/bin/sh", readlink: "/usr/bin/readlink", nsenter: "/usr/bin/nsenter", userIno: bad, netIno: 5 })).toThrow();
  });
  test("QUARANTINE: when the last hold goes back the two numbers are not closed: they stay open and are /dev/null, so nothing else can be given a number a stale runtime names", async () => {
    const dir = mkdtempSync(join(tmpdir(), "moss-quarantine-"));
    try {
      const f = fake();
      const files = [join(dir, "u"), join(dir, "n")]; for (const x of files) writeFileSync(x, "ns");
      const opened: number[][] = [];
      const nets = new SessionNetworks({
        bwrap: "/usr/bin/bwrap", nsenter: "/usr/bin/nsenter", readlink: "/usr/bin/readlink", sh: "/bin/sh", self: { pid: 100, netIno: 7 }, parentOf: (p) => f.parents.get(p),
        startHolder: (): HolderProcess => { f.parents.set(4400, 100); f.parents.set(5400, 4400); f.parents.set(6400, 5400); return { pid: 4400, ready: async () => 6400, kill: () => {} }; },
        openNamespaces: () => { const pair = [openSync(files[0]!, "r"), openSync(files[1]!, "r")]; opened.push(pair); return { user: pair[0]!, net: pair[1]!, name: "net:[9]", ino: 9, userIdentity: { dev: 1, ino: 1 }, netIdentity: { dev: 1, ino: 2 } }; },
        probe: async () => undefined,
      });
      const net = (await nets.open("s", "owner"))!;
      const [u, nn] = opened[0]!;
      expect(fstatSync(u!).ino).toBe(statSync(files[0]!).ino);        // before: the namespace file
      nets.close("s", "owner");
      await new Promise((r) => setTimeout(r, 10));
      const nul = statSync("/dev/null");
      const after = [fstatSync(u!), fstatSync(nn!)];
      console.log(`[local-ports] after the last hold went back: descriptors ${u} and ${nn} are open and are /dev/null: ${after.every((st) => st.rdev === nul.rdev && st.ino === nul.ino)}`);
      expect(after.every((st) => st.rdev === nul.rdev && st.ino === nul.ino)).toBe(true);   // open, and /dev/null
      expect(net.launcher.outer[0].fds).toEqual([u!, nn!]);
      // Close-on-exec: a child the engine starts does not have the parked numbers open (no 512 `/dev/null` descriptors in every plugin host and command).
      const child = Bun.spawnSync(["/bin/sh", "-c", `for n in ${u} ${nn}; do [ -e /dev/fd/$n ] && echo "open $n"; done; true`], { stdio: ["ignore", "pipe", "pipe"] });
      console.log(`[local-ports] a child the engine spawned after the park sees the parked numbers ${u},${nn} open: ${JSON.stringify(child.stdout.toString().trim())}`);
      expect(child.stdout.toString().trim()).toBe("");               // the numbers a stale runtime may name are exactly these
      await nets.closeAll();
      expect(() => fstatSync(u!)).toThrow();                            // the engine's end frees them
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test("QUARANTINE cap: the 257th pair really closes the 1st (the default is 256 pairs, 512 descriptors); the cap is tested here at 3", async () => {
    expect(QUARANTINE_PAIRS).toBe(256);
    const dir = mkdtempSync(join(tmpdir(), "moss-quarantine-"));
    try {
      const f = fake();
      const file = join(dir, "x"); writeFileSync(file, "ns");
      const pairs: number[][] = [];
      let n = 0;
      const nets = new SessionNetworks({
        bwrap: "/usr/bin/bwrap", quarantine: () => true, nsenter: "/usr/bin/nsenter", readlink: "/usr/bin/readlink", sh: "/bin/sh", self: { pid: 100, netIno: 7 }, parentOf: (p) => f.parents.get(p), quarantinePairs: 3,
        startHolder: (): HolderProcess => { const k = ++n; f.parents.set(4500 + k, 100); f.parents.set(5500 + k, 4500 + k); f.parents.set(6500 + k, 5500 + k); return { pid: 4500 + k, ready: async () => 6500 + k, kill: () => {} }; },
        openNamespaces: () => { const pair = [openSync(file, "r"), openSync(file, "r")]; pairs.push(pair); return { user: pair[0]!, net: pair[1]!, name: `net:[${100 + n}]`, ino: 100 + n, userIdentity: { dev: 1, ino: 1 }, netIdentity: { dev: 1, ino: 2 } }; },
        probe: async () => undefined,
      });
      for (let i = 0; i < 4; i++) { await nets.open(`s${i}`, "o"); nets.close(`s${i}`, "o"); await new Promise((r) => setTimeout(r, 10)); }
      const open = (pair: number[]) => pair.map((fd) => { try { fstatSync(fd); return true; } catch { return false; } });
      console.log(`[local-ports] quarantine at a cap of 3 pairs, after 4 stopped namespaces: pair 1 open ${open(pairs[0]!)}, pairs 2-4 open ${[1, 2, 3].map((i) => open(pairs[i]!)).join(" ")}`);
      expect(open(pairs[0]!)).toEqual([false, false]);        // the oldest pair was really closed
      for (const i of [1, 2, 3]) expect(open(pairs[i]!)).toEqual([true, true]);
      await nets.closeAll();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test("the namespace ends when the LAST owner lets go, never before: two drivers of one session that overlap each hold it, and a late close of the first does not take it from the second", async () => {
    const f = fake();
    const owner1 = {}, owner2 = {};
    const net1 = await f.nets.open("s1", owner1);
    const net2 = await f.nets.open("s1", owner2); // a resume while the first driver's eviction is still settling
    expect(net2).toBe(net1);
    f.nets.close("s1", owner1);
    f.nets.close("s1", owner1); // twice: nothing
    await new Promise((r) => setTimeout(r, 5));
    expect(f.killed).toEqual([]);
    f.nets.close("s1", owner2);
    await new Promise((r) => setTimeout(r, 5));
    expect(f.killed).toEqual(["1"]);
    const fresh = await f.nets.open("s1", {});
    expect(fresh?.namespace).toBe("net:[6002]");
    f.nets.closeAll();
    await new Promise((r) => setTimeout(r, 5));
    expect(f.killed.sort()).toEqual(["1", "2"]);
  });
  test("an owner let go while the namespace is still being made is handed nothing (the namespace is stopped as soon as it exists), and neither is a later caller of that closed namespace", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const f = fake();
    const nets = new SessionNetworks({
      bwrap: "/usr/bin/bwrap", quarantine: () => true, nsenter: "/usr/bin/nsenter", readlink: "/usr/bin/readlink", sh: "/bin/sh", self: { pid: 100, netIno: 7 }, parentOf: (p) => f.parents.get(p),
      startHolder: (): HolderProcess => { f.parents.set(4300, 100); f.parents.set(5300, 4300); f.parents.set(6300, 5300); return { pid: 4300, ready: async () => { await gate; return 6300; }, kill: () => f.killed.push("late") }; },
      openNamespaces: (p) => ({ user: p * 10, net: p * 10 + 1, name: `net:[${p}]`, ino: p, userIdentity: { dev: 1, ino: 1 }, netIdentity: { dev: 1, ino: 2 } }), probe: async () => undefined,
    });
    const owner = {};
    const pending = nets.open("s", owner);
    nets.close("s", owner);          // the driver stops while the make waits
    release();
    expect(await pending).toBeUndefined();
    await new Promise((r) => setTimeout(r, 5));
    expect(f.killed).toEqual(["late"]);  // and the namespace that was made is stopped
    const again = await nets.open("s", {});  // a later caller makes its own: never the stopped one's numbers
    expect(again).toBeDefined();
    expect(again!.identities).toEqual([{ dev: 1, ino: 1 }, { dev: 1, ino: 2 }]);
  });
  test("a failed attempt takes out only its own entry: open fails, the session is closed and opened again, and the older attempt's late failure leaves the newer entry alone", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let first = true;
    const f = fake();
    const nets = new SessionNetworks({
      bwrap: "/usr/bin/bwrap", quarantine: () => true, nsenter: "/usr/bin/nsenter", readlink: "/usr/bin/readlink", sh: "/bin/sh", self: { pid: 100, netIno: 7 }, parentOf: (p) => f.parents.get(p),
      startHolder: (): HolderProcess => {
        const mine = first; first = false;
        f.parents.set(4100, 100); f.parents.set(5100, 4100); f.parents.set(6100, 5100);
        f.parents.set(4200, 100); f.parents.set(5200, 4200); f.parents.set(6200, 5200);
        return { pid: mine ? 4100 : 4200, ready: async () => { if (mine) { await gate; throw new Error("the holder ended before it was ready"); } return 6200; }, kill: () => f.killed.push(mine ? "old" : "new") };
      },
      openNamespaces: (p) => ({ user: p * 10, net: p * 10 + 1, name: `net:[${p}]`, ino: p, userIdentity: { dev: 1, ino: 1 }, netIdentity: { dev: 1, ino: 2 } }), probe: async () => undefined,
    });
    const ownerA = {};
    const old = nets.open("s", ownerA);
    nets.close("s", ownerA);          // the session let go while its first attempt is still starting
    const newer = nets.open("s", {});  // and opened again: a new entry
    release();
    expect(await old).toBeUndefined();
    const made = await newer;
    expect(made).toBeDefined();
    expect(await nets.open("s", {})).toBe(made); // the newer entry is still there, not deleted by the old one's failure
  });
  test("a holder that can't start gives undefined (said once, the holder killed) and is retried at the next open; no bubblewrap or no nsenter gives undefined", async () => {
    let failing = true;
    const f = fake({ fail: () => failing });
    expect(await f.nets.open("s1")).toBeUndefined();
    expect(await f.nets.open("s1")).toBeUndefined();
    expect(f.log.length).toBe(1);
    expect(f.log[0]).toContain("each command keeps a network namespace of its own");
    expect(f.killed.length).toBe(2);
    failing = false;
    expect(await f.nets.open("s1")).toBeDefined();
    const none = new SessionNetworks({ bwrap: undefined, nsenter: "/usr/bin/nsenter" });
    expect(await none.open("s")).toBeUndefined();
    expect(none.available).toBe(false);
    const noNsenter = new SessionNetworks({ bwrap: "/usr/bin/bwrap", nsenter: undefined });
    expect(await noNsenter.open("s")).toBeUndefined();
    expect(noNsenter.available).toBe(false);
  });
  test("a namespace nsenter can't join gives undefined (said once, the holder killed), and the next open tries again", async () => {
    let problem: string | undefined = "joining it failed (exit 1, interfaces \"\", nsenter: reassociate to namespace 'ns/net' failed: Operation not permitted)";
    const f = fake({ probe: () => problem });
    expect(await f.nets.open("s1")).toBeUndefined();
    expect(await f.nets.open("s1")).toBeUndefined();
    expect(f.log.length).toBe(1);
    expect(f.log[0]).toContain("Operation not permitted");
    expect(f.killed.length).toBe(2);
    problem = undefined;
    expect(await f.nets.open("s1")).toBeDefined();
  });
  test("a pid that is not the holder's own descendant is refused before any namespace is opened: another session's holder shell, the engine itself, a process that is gone", async () => {
    const f = fake();
    const a = await f.nets.open("a");                  // session a: holder 1, shell 6001
    expect(a).toBeDefined();
    const opened: number[] = [];
    for (const [label, printed] of [["another session's holder shell", 6001], ["the engine's own pid", 100], ["a pid with no process", 77777]] as const) {
      const g = fake({ printed: () => printed });
      g.parents.set(6001, 5001); g.parents.set(5001, 4001); g.parents.set(4001, 100); // the other holder's chain, as in the same computer
      const net = new SessionNetworks({ bwrap: "/usr/bin/bwrap", quarantine: () => true, nsenter: "/usr/bin/nsenter", readlink: "/usr/bin/readlink", sh: "/bin/sh", self: { pid: 100, netIno: 7 }, parentOf: (p) => g.parents.get(p),
        startHolder: (): HolderProcess => { g.parents.set(4009, 100); g.parents.set(5009, 4009); g.parents.set(6009, 5009); return { pid: 4009, ready: async () => printed, kill: () => g.killed.push("9") }; },
        openNamespaces: (p) => { opened.push(p); return { user: 1, net: 2, name: "x", ino: p }; }, probe: async () => undefined, log: (l) => g.log.push(l) });
      expect(await net.open("b")).toBeUndefined();
      console.log(`[local-ports] a printed pid that is ${label}: refused ("${g.log[0] ?? ""}")`);
      expect(g.log[0]).toContain("not its own descendant");
      expect(g.killed).toEqual(["9"]);
    }
    expect(opened).toEqual([]);
  });
  test("a namespace whose inode another live session holds, or the engine's own, is refused; two sessions never share an inode", async () => {
    const f = fake({ inode: () => 555 });            // every holder's namespace has the same inode
    const a = await f.nets.open("a");
    const b = await f.nets.open("b");
    expect(a).toBeDefined();
    expect(b).toBeUndefined();
    expect(f.log[0]).toContain("already held by another session");
    f.nets.close("a");
    await new Promise((r) => setTimeout(r, 5));
    expect(await f.nets.open("b")).toBeDefined();    // once a's ended, the inode is free
    const own = fake({ inode: () => 7 });            // the engine's own namespace is never a session's
    expect(await own.nets.open("x")).toBeUndefined();
    expect(own.log[0]).toContain("the engine's own");
  });
  test("an engine namespace name that does not parse fails closed: no namespace is made, and the holder is killed", async () => {
    const f = fake();
    const killed: string[] = [];
    const nets = new SessionNetworks({ bwrap: "/usr/bin/bwrap", quarantine: () => true, nsenter: "/usr/bin/nsenter", readlink: "/usr/bin/readlink", sh: "/bin/sh", self: { pid: 100, netIno: Number.NaN }, parentOf: (p) => f.parents.get(p),
      startHolder: (): HolderProcess => ({ pid: 4000, ready: async () => 6000, kill: () => killed.push("x") }),
      openNamespaces: () => { throw new Error("must not be opened"); }, log: (l) => f.log.push(l) });
    expect(await nets.open("s")).toBeUndefined();
    expect(killed).toEqual(["x"]);
    expect(f.log[0]).toContain("could not be read");
  });
  test("an environment that can't give a session its namespace TELLS the person ONCE PER ENGINE RUN per reason, in one plain sentence with the reason: 50 sessions, one notice; another reason, another notice; never one per session", async () => {
    const told: string[] = [];
    const tell = (s: string, text: string) => told.push(`${s}: ${text}`);
    const none = new SessionNetworks({ bwrap: undefined, nsenter: "/usr/bin/nsenter", tell });
    for (let i = 0; i < 50; i++) await none.open(`session-${i}`);
    expect(told.length).toBe(1);                         // 50 sessions, one notice
    expect(told[0]).toContain("session-0: Local ports are unavailable on this environment");
    expect(told[0]).toContain("bubblewrap isn't installed");
    const noNsenter = new SessionNetworks({ bwrap: "/usr/bin/bwrap", nsenter: undefined, tell });
    await noNsenter.open("c");
    expect(told.length).toBe(2);                         // a second, different reason: a second notice
    expect(told[1]).toContain("`nsenter` isn't installed");
    // A refused holder: the same refusal with other pids is the same reason, whichever the session.
    const f = fake({ fail: () => true });
    let n = 0;
    const refusing = new SessionNetworks({ bwrap: "/usr/bin/bwrap", quarantine: () => true, nsenter: "/usr/bin/nsenter", readlink: "/usr/bin/readlink", sh: "/bin/sh", self: { pid: 100, netIno: 7 }, parentOf: (p) => f.parents.get(p), tell,
      startHolder: (): HolderProcess => ({ pid: 4999, ready: async () => { throw new Error(`the holder ended before it was ready: bwrap: setting up uid map for pid ${++n}: Permission denied`); }, kill: () => {} }) });
    for (let i = 0; i < 50; i++) await refusing.open(`other-${i}`);
    console.log(`[local-ports] the sentence a person is told when the holder can't be made (50 sessions, once): ${told[2]}`);
    expect(told.length).toBe(3);
    expect(told[2]).toContain("would not let MOSS make a private network space");
    expect(told[2]).toContain("setting up uid map for pid 1: Permission denied");
    expect(told[2]).toContain("Every command still runs, in its own isolated network, as before.");
    const fine = fake();
    expect(await fine.nets.open("e")).toBeDefined();
    expect(told.length).toBe(3);                         // a namespace that was made says nothing
  });
  test("descendantOf: the parent chain must reach the ancestor within four steps", () => {
    const parents = new Map([[10, 9], [9, 8], [8, 7], [7, 6], [6, 5], [5, 1]]);
    expect(descendantOf(10, 8, (p) => parents.get(p))).toBe(true);
    expect(descendantOf(10, 6, (p) => parents.get(p))).toBe(true);  // four steps
    expect(descendantOf(10, 5, (p) => parents.get(p))).toBe(false); // five steps
    expect(descendantOf(10, 99, (p) => parents.get(p))).toBe(false);
    expect(descendantOf(11, 8, (p) => parents.get(p))).toBe(false); // no such process
  });
  test("the version gates: the runtime CAN run a joined namespace from 0.0.104; local ports are ON in production from 0.0.105 (a command's user id is the person's own); an unreadable version is neither", () => {
    expect(NETWORK_NAMESPACE_RUNTIME_MIN).toBe("0.0.104");
    expect(LOCAL_PORTS_RUNTIME_MIN).toBe("0.0.105");
    for (const [v, can, on] of [["0.0.102", false, false], ["0.0.103", false, false], ["0.0.104", true, false], ["0.0.105", true, true], ["0.1.0", true, true], ["0.0.99", false, false], ["dev", false, false]] as const) {
      expect([v, runtimeAtLeast(v, NETWORK_NAMESPACE_RUNTIME_MIN), runtimeAtLeast(v, LOCAL_PORTS_RUNTIME_MIN)]).toEqual([v, can, on]);
    }
  });

});
