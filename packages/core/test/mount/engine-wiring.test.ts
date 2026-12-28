// The engine's mount pieces as the daemon wires them (src/mount/engine-wiring.ts): nothing acts while the switch is
// off; writes are on only with the switch AND the pinned runtime at the deny union; a mount's requests, a grant and a
// grant folder's stat reach the other computer as that session's own tree call (Studio mounts Beta on the fake link,
// two computers in one process; no kernel mount); a grant ends on the holder it began on; the per-command sandbox is
// Linux's only, after the switch, the launcher pair and the descriptor calls.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { peerFolderFor, type PeerFolderOptions } from "../../src/fence/peer-floor";
import { setMountSwitchForTest } from "../../src/mount/engine-mounts";
import { mountSupportHere, mountWiring, type MountWiringOptions } from "../../src/mount/engine-wiring";
import { setEntryRecords } from "../../src/mount/entry-records";
import { makeEntryHome } from "../helpers/entry-home";
import { MountError } from "../../src/mount/link";
import type { ToolExecutor } from "../../src/tree/service";
import { answersFor, makePhone } from "../tree/answer-support";
import { Cluster } from "../tree/cluster-support";

let cluster: Cluster | undefined;
afterEach(() => { cluster?.close(); cluster = undefined; setMountSwitchForTest(undefined); });
const signal = new AbortController().signal;
const errnoOf = (p: Promise<unknown>) => p.then(() => "ok", (e: unknown) => (e instanceof MountError ? e.errno : `${(e as { code?: string }).code}`));
const caller = (session: string) => ({ as: { kind: "session" as const, sessionId: session, sessionKind: "bot" as const, bot: "luna" }, level: "automatic" as const });

async function setup(o: { runtime?: string; running?: string[] } = {}) {
  if (process.platform === "win32") return undefined;
  const phone = await makePhone();
  cluster = new Cluster();
  const studio = await cluster.add("Studio", { answers: () => answersFor(phone), askUser: () => phone.ask });
  const beta = await cluster.add("Beta", {
    answers: () => answersFor(phone), askUser: () => phone.ask, reviewer: () => async () => "safe",
    executor: (_name, home) => {
      const floor: PeerFolderOptions = { userHome: home, mossHome: join(home, ".moss"), os: "macos", pathFolders: [] };
      const e: ToolExecutor = { async run() { return { output: {}, isError: false }; }, peerFolder: (x) => peerFolderFor(x, floor) };
      return e;
    },
  });
  await cluster.get("Beta").node.registry.setLevel("Beta", "automatic", { via: "terminal" });
  await cluster.join();
  mkdirSync(join(beta.home, "proj", "src"), { recursive: true });
  writeFileSync(join(beta.home, "proj", "a.txt"), "hello");
  const running = new Set(o.running ?? ["b_luna", "s_side"]);
  // The sessions the manager has at the bot's place (usually those running here).
  const place = new Set(running);
  const asCalled: string[] = [];
  const opts: MountWiringOptions = {
    os: "linux", mossHome: join(studio.home, ".moss"),
    manager: { folders: () => ["Beta"], sessionsOf: () => [...place], prepare: async () => [], attach: () => {}, commandFailed: () => {}, tell: () => {} },
    tree: { mountReach: (p, c) => { asCalled.push(`${(c.as as { sessionId: string }).sessionId} ${c.level ?? ""} ${p}`); return studio.node.tree.mountReach(p, c); } },
    callerOf: (s) => (running.has(s) ? caller(s) : undefined),
    pair: () => ({ mossMount: "/usr/lib/moss/moss-mount", bwrap: "/usr/bin/bwrap" }),
    runtime: o.runtime ?? "0.0.101",
    fds: () => ({ socketpair: () => [0, 0], pipeHolding: () => 0, close: () => {} }),
  };
  return { w: mountWiring(opts), opts, beta, asCalled, running, place, phone };
}

const cmd = "cp out.txt home/Beta/proj/out.txt";

describe("the engine's mount pieces, wired", () => {
  test("support: the switch first; off, the launcher pair is never looked at (nothing is run)", () => {
    let asked = 0;
    const pair = () => { asked++; return { mossMount: "/usr/lib/moss/moss-mount", bwrap: "/usr/bin/bwrap" }; };
    setMountSwitchForTest({ linux: false });
    expect(mountSupportHere("linux", { pair })()).toEqual({ none: "live folders are off on this environment for now" });
    expect(asked).toBe(0);
    setMountSwitchForTest({ linux: true });
    expect(mountSupportHere("linux", { pair })()).toEqual({ scope: "command" });
    expect(asked).toBe(1);
    expect(mountSupportHere("linux", { pair: () => ({ why: "bubblewrap isn't installed" }) })()).toEqual({ none: "bubblewrap isn't installed" });
  });

  test("writes are off with the switch off, and with it on below the deny union (0.0.98 to 0.0.100): nothing asked of the holder", async () => {
    for (const [on, runtime] of [[false, "0.0.101"], [true, "0.0.99"], [true, "0.0.100"]] as const) {
      setMountSwitchForTest({ linux: on });
      const s = await setup({ runtime });
      if (!s) return;
      await s.w.writes.before({ session: "b_luna", scratch: "/s", toolUseId: "t1", command: cmd, signal });
      expect(s.asCalled).toEqual([]);
      expect(s.w.writes.take("b_luna", "t1", cmd)).toEqual([]);
      cluster?.close(); cluster = undefined;
    }
  });

  test("on: the grant folder's stat and the grant reach Beta as the session's own tree call; the change rides the grant; after it, the grant is let go on Beta and a change is EROFS", async () => {
    setMountSwitchForTest({ linux: true });
    const s = await setup();
    if (!s) return;
    await s.w.writes.before({ session: "b_luna", scratch: "/s", toolUseId: "t1", command: cmd, signal });
    // The stat of the named folder, then the grant at Beta's root, both as b_luna at its level.
    expect(s.asCalled.some((x) => x === "b_luna automatic home/Beta/proj/out.txt" || x === "b_luna automatic home/Beta/proj")).toBe(true);
    expect(s.asCalled.at(-1)).toBe("b_luna automatic home/Beta");
    expect(s.asCalled.every((x) => x.startsWith("b_luna automatic "))).toBe(true);
    const taken = s.w.writes.take("b_luna", "t1", cmd);
    expect(taken.map((g) => g.folder)).toEqual(["home/Beta/proj"]);
    expect(s.w.writable("Beta", "b_luna")).toBe(true);
    const requests = s.w.requests("Beta", "b_luna");
    await requests("mount.create", { path: "proj/out.txt", exclusive: true }, signal);
    await requests("mount.write", { path: "proj/out.txt", offset: 0, data: Buffer.from("made").toString("base64") }, signal);
    expect(await requests("mount.fsync", { path: "proj/out.txt" }, signal)).toEqual({ ok: true });
    expect(await errnoOf(requests("mount.fsync", { path: "proj/missing" }, signal))).toBe("not_found");
    expect(await errnoOf(requests("mount.fsync", { path: "elsewhere/out.txt" }, signal))).toBe("EROFS");
    expect(readFileSync(join(s.beta.home, "proj", "out.txt"), "utf8")).toBe("made");
    // Outside the grant's folder: EROFS here, nothing touched there.
    expect(await errnoOf(requests("mount.mkdir", { path: "elsewhere" }, signal))).toBe("EROFS");
    await s.w.writes.after({ session: "b_luna", toolUseId: "t1", command: cmd });
    expect(s.w.writable("Beta", "b_luna")).toBe(false);
    expect(await errnoOf(requests("mount.fsync", { path: "proj/out.txt" }, signal))).toBe("EROFS");
    expect(await errnoOf(requests("mount.write", { path: "proj/out.txt", offset: 0, data: Buffer.from("again").toString("base64") }, signal))).toBe("EROFS");
    // On Beta itself the grant is gone: a change sent with its id (as a peer could) is refused there.
    const r = s.opts.tree.mountReach("home/Beta/proj/out.txt", caller("b_luna"));
    expect(await errnoOf(r.holder.writeAt("home/Beta/proj/out.txt", 0, { encoding: "utf8", text: "x" }, { ...r.call, noCard: true, grant: taken[0]!.id }))).not.toBe("ok");
    expect(readFileSync(join(s.beta.home, "proj", "out.txt"), "utf8")).toBe("made");
  });

  test("writes.before never throws: a session not running here, or an environment that refuses the stat, is simply no grant", async () => {
    setMountSwitchForTest({ linux: true });
    const s = await setup({ running: [] });
    if (!s) return;
    await s.w.writes.before({ session: "b_luna", scratch: "/s", toolUseId: "t1", command: cmd, signal });
    expect(s.w.writes.take("b_luna", "t1", cmd)).toEqual([]);
  });

  test("a mount's reads go as the place's owner (the bot's own conversation) through the tree; a session not running here reaches nothing", async () => {
    setMountSwitchForTest({ linux: true });
    const s = await setup();
    if (!s) return;
    const dir = (await s.w.requests("Beta", "s_side")("mount.readdir", { path: "proj" }, signal)) as { entries: { name: string }[] };
    expect(dir.entries.map((e) => e.name)).toEqual(["a.txt", "src"]);
    expect(s.asCalled).toEqual(["b_luna automatic home/Beta/proj"]);
    s.place.add("b_gone"); // listed by the place (its reader, by id), not running here: its caller is unknown
    expect(await errnoOf(s.w.requests("Beta", "s_side")("mount.getattr", { path: "proj" }, signal))).toBe("closed");
  });

  test("the per-command sandbox: Linux only, after the switch, the launcher pair and the descriptor calls, and the runtime at the deny union", () => {
    const base = () => ({ enabled: true });
    const session = { id: "b_luna", scratch: "/s" };
    let pairs = 0;
    const o = (x: Partial<MountWiringOptions> = {}): MountWiringOptions => ({
      os: "linux", mossHome: "/moss-home-unused", manager: { folders: () => [], sessionsOf: () => [], prepare: async () => [], attach: () => {}, commandFailed: () => {}, tell: () => {} },
      tree: { mountReach: () => { throw new Error("unused"); } }, callerOf: () => undefined,
      pair: () => { pairs++; return { mossMount: "/usr/lib/moss/moss-mount", bwrap: "/usr/bin/bwrap" }; }, runtime: "0.0.101",
      fds: () => ({ socketpair: () => [0, 0], pipeHolding: () => 0, close: () => {} }), ...x,
    });
    setMountSwitchForTest({ linux: false, macos: false });
    expect(mountWiring(o()).commandSandbox(session, base)).toBeUndefined(); // switch off
    expect(pairs).toBe(0);
    setMountSwitchForTest({ linux: true, macos: true });
    expect(mountWiring(o({ os: "macos" })).commandSandbox(session, base)).toBeUndefined();
    expect(pairs).toBe(0);
    // No launcher a package put in place (an AppImage): no hook, the session's own settings as before.
    expect(mountWiring(o({ pair: () => ({ why: "no mount launcher is installed (MOSS's deb or rpm installs one)", noPackage: true }) })).commandSandbox(session, base)).toBeUndefined();
    expect(mountWiring(o({ fds: () => undefined })).commandSandbox(session, base)).toBeUndefined();
    for (const old of ["0.0.99", "0.0.100"]) expect(mountWiring(o({ runtime: old })).commandSandbox(session, base)).toBeUndefined();
    const c = mountWiring(o()).commandSandbox(session, base);
    expect(c?.sandboxFor).toBeFunction();
    expect(c?.ended).toBeFunction();
  });

  test("support read at each command: a session whose runtime opened before the launcher could be had gets its live folders at its next command, no reopen", async () => {
    setMountSwitchForTest({ linux: true });
    let ready = false, prepared = 0;
    const w = mountWiring({
      os: "linux", mossHome: "/moss-home-unused",
      manager: { folders: () => [], sessionsOf: () => [], prepare: async () => { prepared++; return []; }, attach: () => {}, commandFailed: () => {}, tell: () => {} },
      tree: { mountReach: () => { throw new Error("unused"); } }, callerOf: () => undefined,
      pair: () => (ready ? { mossMount: "/usr/lib/moss/moss-mount", bwrap: "/usr/bin/bwrap" } : { why: "the mount launcher couldn't say which bubblewrap it runs" }), runtime: "0.0.106",
      fds: () => ({ socketpair: () => [0, 0], pipeHolding: () => 0, close: () => {} }),
    });
    const hook = w.commandSandbox({ id: "b_luna", scratch: "/s" }, () => ({ enabled: true }));
    expect(hook).toBeDefined(); // installed at the open although no launcher answered yet
    const call = { command: "ls", cwd: "/s", background: false, attempt: 0 };
    const first = await hook!.sandboxFor(call);
    expect(prepared).toBe(0); // no support yet: nothing made, the session's own settings
    expect((first as { launcher?: unknown }).launcher).toBeUndefined();
    ready = true;
    await hook!.sandboxFor(call);
    expect(prepared).toBe(1); // the next command: the live folders are prepared
  });

  test("the wiring itself holds every recorded entry's home/ in each command's answer: a botless session made after the turn's draw is denied in another bot's very next command, and a folder in no record is not", async () => {
    setMountSwitchForTest({ linux: true });
    const moss = realpathSync(mkdtempSync(join(tmpdir(), "wiring-entries-")));
    try {
      const made: string[] = [];
      const makeEntry = (id: string) => { const d = join(moss, "scratch", "_", id); mkdirSync(d, { recursive: true }); makeEntryHome(d); made.push(id); };
      const sessions = ["s_aaaaaaaaaaaa"];
      makeEntry("s_aaaaaaaaaaaa");
      setEntryRecords({ bots: () => [], sessions: () => sessions }, { draw: true });
      const own = join(moss, "scratch", "xbot");
      mkdirSync(own, { recursive: true });
      // As the daemon builds it: the options its own call gives (the MOSS home among them), nothing injected for the entries.
      const w = mountWiring({
        os: "linux", mossHome: moss,
        manager: { folders: () => [], sessionsOf: () => [], prepare: async () => [], attach: () => {}, commandFailed: () => {}, tell: () => {} },
        tree: { mountReach: () => { throw new Error("unused"); } }, callerOf: () => undefined,
        pair: () => ({ mossMount: "/usr/lib/moss/moss-mount", bwrap: "/usr/bin/bwrap" }), runtime: "0.0.103",
        fds: () => ({ socketpair: () => [0, 0], pipeHolding: () => 0, close: () => {} }),
      });
      let draws = 0;
      const base = () => { draws++; return { enabled: true, filesystem: { allowWrite: [own], denyWrite: [] as string[], denyRead: [] as string[] } }; };
      const hook = w.commandSandbox({ id: "b_xbot", scratch: own }, base);
      expect(hook).toBeDefined();
      const denyOf = async (id: string) => ((await hook!.sandboxFor({ command: "true", cwd: own, background: false, attempt: 0, toolUseId: id })).filesystem as { denyWrite: string[] }).denyWrite;
      const first = await denyOf("t1");
      expect(first).toContain(join(moss, "scratch", "_", "s_aaaaaaaaaaaa", "home"));
      // Another session is made while the turn runs; the bot also makes a folder of its own in scratch/_ (in no record).
      sessions.push("s_bbbbbbbbbbbb");
      makeEntry("s_bbbbbbbbbbbb");
      mkdirSync(join(moss, "scratch", "_", "made-by-a-bot", "home"), { recursive: true });
      const next = await denyOf("t2");
      console.log(`engine-wiring: command 1 held ${first.filter((d) => d.endsWith("/home")).length} entry home(s), the next ${next.filter((d) => d.endsWith("/home")).length}; the turn's own draw ran ${draws} time(s) for 2 commands`);
      expect(next).toContain(join(moss, "scratch", "_", "s_bbbbbbbbbbbb", "home"));
      expect(next).toContain(join(moss, "scratch", "_", "s_aaaaaaaaaaaa", "home"));
      expect(next.some((d) => d.includes("made-by-a-bot"))).toBe(false);
      expect(draws).toBe(2); // each command re-reads its settings; the entries come from the records, never from the draw
    } finally {
      setEntryRecords(undefined);
      rmSync(moss, { recursive: true, force: true });
    }
  });
});
