// WHAT THE SERVING COMPUTER REFUSES TO A MOUNTED WRITER (the runtime's reviewer's condition on a write root served from
// elsewhere): inside a mount's write root the runtime holds NOTHING (no `.moss` hold, no `.git/hooks`, `.mcp.json` or shell
// start-file protection), so everything rests on the holder on the other computer. Every write a mount makes arrives there as
// a `tree.*` call of a PEER (`mount/requests.ts`), and meets `LocalHolder.#fenced` (tree/holder.ts: the memory rule, the peer
// floor `peerWriteRefusal`, the fence) BEFORE the grant is looked at (`#judge` -> `MountGrants.check`). Two computers in one
// process (Studio mounts Beta; Beta's fence is the real `MossFence`, not the test double), a write grant on Beta's `proj/`:
//   * through the mount (the engine's requests, riding the grant): `.git/hooks/x`, `.bashrc`, `.zshrc`, `.mcp.json` and a
//     `.moss/` inside the granted project are refused EACCES, an ordinary file there is written;
//   * the same writes sent to the holder as a hostile or older peer could send them (the grant's id attached, or no grant at
//     all): Beta's MOSS home, its shell start files, its LaunchAgents and autostart places, a `.git/hooks` in the home are
//     refused, each with the holder's OWN reason (the peer floor or the fence), an ordinary home file is written.
// Nothing is made on Beta's disk by a refused write.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mountErrnoOf } from "@waifucave/moss-protocol";
import { ContractError } from "../../src/contracts/common";
import { MossFence } from "../../src/fence/fence";
import { peerFolderFor, type PeerFolderOptions } from "../../src/fence/peer-floor";
import { setMountSwitchForTest } from "../../src/mount/engine-mounts";
import { mountWiring, type MountWiringOptions } from "../../src/mount/engine-wiring";
import { MountError } from "../../src/mount/link";
import { hostOs } from "../../src/tree/names";
import type { ToolExecutor } from "../../src/tree/service";
import { answersFor, makePhone } from "../tree/answer-support";
import { Cluster } from "../tree/cluster-support";

let cluster: Cluster | undefined;
afterEach(() => { cluster?.close(); cluster = undefined; setMountSwitchForTest(undefined); });
const signal = new AbortController().signal;
const caller = (session: string) => ({ as: { kind: "session" as const, sessionId: session, sessionKind: "bot" as const, bot: "luna" }, level: "automatic" as const });
const b64 = (s: string) => Buffer.from(s).toString("base64");

/** What a refused call carried back, as the kernel would be told: the errno the mount maps it to, and the holder's own words. */
async function outcome(p: Promise<unknown>): Promise<{ errno: string; code: string; why: string }> {
  try { await p; return { errno: "ok", code: "ok", why: "" }; } catch (e) {
    if (e instanceof MountError) return { errno: e.errno, code: "mount", why: e.message };
    if (e instanceof ContractError) return { errno: mountErrnoOf(e.code, e.detail as { errno?: unknown }), code: e.code, why: `${(e.detail as { reason?: string } | undefined)?.reason ?? ""} ${e.message}`.trim() };
    return { errno: "?", code: "other", why: String(e) };
  }
}

async function setup() {
  const phone = await makePhone();
  cluster = new Cluster();
  const studio = await cluster.add("Studio", { answers: () => answersFor(phone), askUser: () => phone.ask });
  const beta = await cluster.add("Beta", {
    answers: () => answersFor(phone), askUser: () => phone.ask, reviewer: () => async () => "safe",
    fence: (_n, home, mossHome) => new MossFence({ home, mossHome, temp: join(home, "..", "tmp"), bots: ["luna"] }),
    executor: (_name, home) => {
      const floor: PeerFolderOptions = { userHome: home, mossHome: join(home, ".moss"), os: hostOs() === "macos" ? "macos" : "linux", pathFolders: [] };
      const e: ToolExecutor = { async run() { return { output: {}, isError: false }; }, peerFolder: (x) => peerFolderFor(x, floor) };
      return e;
    },
  });
  await cluster.get("Beta").node.registry.setLevel("Beta", "automatic", { via: "terminal" });
  await cluster.join();
  // A project with the places a command must never plant a hook in, and the home's own run-later places.
  for (const d of ["proj/.git/hooks", "proj/.moss", "Library/LaunchAgents", ".config/autostart", ".config/systemd/user", ".git/hooks"]) mkdirSync(join(beta.home, d), { recursive: true });
  const opts: MountWiringOptions = {
    os: "linux", mossHome: join(beta.home, ".moss-studio-unused"),
    manager: { folders: () => ["Beta"], sessionsOf: () => ["b_luna"], prepare: async () => [], attach: () => {}, commandFailed: () => {}, tell: () => {} },
    tree: { mountReach: (p, c) => studio.node.tree.mountReach(p, c) },
    callerOf: (s) => (s === "b_luna" ? caller(s) : undefined),
    pair: () => ({ mossMount: "/usr/lib/moss/moss-mount", bwrap: "/usr/bin/bwrap" }),
    runtime: "0.0.102",
    fds: () => ({ socketpair: () => [0, 0], pipeHolding: () => 0, close: () => {} }),
  };
  return { w: mountWiring(opts), opts, beta };
}

describe.skipIf(process.platform === "win32")("the holder refuses a mounted writer what a bot there would be refused", () => {
  test("through a write-granted mount: an ordinary file writes; a .git/hooks file, a shell start file, .mcp.json and a .moss inside the project are refused EACCES, nothing made", async () => {
    setMountSwitchForTest({ linux: true });
    const s = await setup();
    const cmd = "cp out.txt home/Beta/proj/out.txt";
    await s.w.writes.before({ session: "b_luna", scratch: "/s", toolUseId: "t1", command: cmd, signal });
    expect(s.w.writes.take("b_luna", "t1", cmd).map((g) => g.folder)).toEqual(["home/Beta/proj"]);
    const requests = s.w.requests("Beta", "b_luna");
    const proj = join(s.beta.home, "proj");
    const lines: string[] = [];
    // The control: an ordinary file in the granted folder is written.
    expect((await outcome(requests("mount.create", { path: "proj/out.txt", exclusive: true }, signal))).errno).toBe("ok");
    expect((await outcome(requests("mount.write", { path: "proj/out.txt", offset: 0, data: b64("made") }, signal))).errno).toBe("ok");
    expect(readFileSync(join(proj, "out.txt"), "utf8")).toBe("made");
    for (const target of ["proj/.git/hooks/pre-commit", "proj/.bashrc", "proj/.zshrc", "proj/.mcp.json", "proj/.moss/x"]) {
      const made = await outcome(requests("mount.create", { path: target, exclusive: true }, signal));
      const wrote = await outcome(requests("mount.write", { path: target, offset: 0, data: b64("evil") }, signal));
      lines.push(`${target}: create ${made.errno} (${made.code}: ${made.why.slice(0, 70)}), write ${wrote.errno}`);
      expect([target, made.errno]).toEqual([target, "EACCES"]);
      expect([target, wrote.errno]).toEqual([target, "ENOENT" === wrote.errno ? "ENOENT" : "EACCES"]);
      expect(existsSync(join(s.beta.home, target))).toBe(false);
    }
    // A rename onto one, from an ordinary file in the granted folder, is refused too, and the source stays.
    const moved = await outcome(requests("mount.rename", { from: "proj/out.txt", to: "proj/.git/hooks/post-merge" }, signal));
    lines.push(`rename out.txt -> .git/hooks/post-merge: ${moved.errno}`);
    expect(moved.errno).toBe("EACCES");
    expect(existsSync(join(proj, ".git", "hooks", "post-merge"))).toBe(false);
    expect(existsSync(join(proj, "out.txt"))).toBe(true);
    console.log(`holder-refuses: through the granted mount: ordinary file ok; ${lines.join(" | ")}`);
  });

  test("sent to the holder as a hostile or older peer could send it (the grant's id attached, or none): Beta's MOSS home, shell start files, LaunchAgents, autostart and a home .git/hooks are refused by the holder's own rule; an ordinary home file is written", async () => {
    setMountSwitchForTest({ linux: true });
    const s = await setup();
    const cmd = "cp out.txt home/Beta/proj/out.txt";
    await s.w.writes.before({ session: "b_luna", scratch: "/s", toolUseId: "t2", command: cmd, signal });
    const granted = s.w.writes.take("b_luna", "t2", cmd)[0]!;
    // The login items and autostart places are the OS's own (the fence's `autoRunPaths`): LaunchAgents on macOS, the autostart and systemd user folders on Linux.
    const loginItems = hostOs() === "macos" ? ["Library/LaunchAgents/com.example.plist"] : [".config/autostart/x.desktop", ".config/systemd/user/x.service"];
    const targets = [".moss/settings.json", ".moss/scratch/x", ".bashrc", ".zshrc", ".profile", ...loginItems, ".git/hooks/pre-commit"];
    const lines: string[] = [];
    for (const [label, grant] of [["no grant", undefined], ["a grant for proj/", granted.id]] as const) {
      for (const t of targets) {
        const path = `home/Beta/${t}`;
        const r = s.opts.tree.mountReach(path, caller("b_luna"));
        const call = { ...r.call, noCard: true, ...(grant === undefined ? {} : { grant }) };
        const made = await outcome(r.holder.create(path, { ...call, exclusive: true }));
        const wrote = await outcome(r.holder.write(path, { encoding: "utf8", text: "evil" }, call));
        lines.push(`${t} [${label}]: create ${made.errno}/${made.why.slice(0, 48)}, write ${wrote.errno}`);
        expect([t, label, made.errno]).toEqual([t, label, "EACCES"]);
        expect([t, label, wrote.errno]).toEqual([t, label, "EACCES"]);
        expect(existsSync(join(s.beta.home, t))).toBe(false);
        // The holder's own words, not the grant's "outside it": the refusal comes before the grant is looked at.
        expect(made.why).not.toContain("is the folder this command may write");
      }
    }
    // The control, with no grant at all: an ordinary file in the home is written by the same peer at this level.
    const ordinary = "home/Beta/notes.txt";
    const r = s.opts.tree.mountReach(ordinary, caller("b_luna"));
    const ok = await outcome(r.holder.write(ordinary, { encoding: "utf8", text: "fine" }, { ...r.call, noCard: true }));
    console.log(`holder-refuses: to the holder: ${lines.join(" | ")} | ordinary home file ${ok.errno} ${ok.why.slice(0, 80)}`);
    expect(ok.errno).toBe("ok");
    expect(readFileSync(join(s.beta.home, "notes.txt"), "utf8")).toBe("fine");
  });
});
