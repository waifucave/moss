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
import { existsSync, mkdirSync, readFileSync, readlinkSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { mountErrnoOf } from "@waifucave/moss-protocol";
import { ContractError } from "../../src/contracts/common";
import { MossFence } from "../../src/fence/fence";
import { personReadRules } from "../../src/fence/person-reads";
import { peerFolderFor, type PeerFolderOptions } from "../../src/fence/peer-floor";
import { setMountSwitchForTest } from "../../src/mount/engine-mounts";
import { mountWiring, type MountWiringOptions } from "../../src/mount/engine-wiring";
import { MountError } from "../../src/mount/link";
import { hostOs } from "../../src/tree/names";
import type { ToolExecutor } from "../../src/tree/service";
import { answersFor, makePhone } from "../tree/answer-support";
import { Cluster } from "../tree/cluster-support";

let cluster: Cluster | undefined;
/** Beta's read rules as the person has written them (read at each request, as the daemon's live reader does). */
let readRules: string[] = [];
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
    // Held to its folders whatever the level (`test/computers/peer-open.test.ts` has the levels with no sandbox).
    held: true,
    answers: () => answersFor(phone), askUser: () => phone.ask, reviewer: () => async () => "safe",
    fence: (_n, home, mossHome) => new MossFence({ home, mossHome, temp: join(home, "..", "tmp"), bots: ["luna"] }),
    personReads: (_n, home) => () => personReadRules({ user: readRules, userHome: home, sdkHome: join(home, ".moss", "sdk") }),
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
  test("through a write-granted mount, every other kind of change to a held place is refused EACCES and leaves it as it was: mkdir, a size or executable-bit change, unlink, rmdir, a rename out of it, a link made in it; a link made beside it leads nowhere a write is let through", async () => {
    setMountSwitchForTest({ linux: true });
    const s = await setup();
    const proj = join(s.beta.home, "proj");
    const files: Record<string, string> = { ".bashrc": "export A=1\n", ".git/hooks/pre-commit": "#!/bin/sh\n", ".mcp.json": "{}\n", ".moss/keep": "x" };
    for (const [rel, text] of Object.entries(files)) { mkdirSync(join(proj, rel, ".."), { recursive: true }); writeFileSync(join(proj, rel), text); }
    mkdirSync(join(proj, ".moss", "emptied"), { recursive: true });
    const cmd = "cp out.txt home/Beta/proj/out.txt";
    await s.w.writes.before({ session: "b_luna", scratch: "/s", toolUseId: "t3", command: cmd, signal });
    expect(s.w.writes.take("b_luna", "t3", cmd).map((g) => g.folder)).toEqual(["home/Beta/proj"]);
    const requests = s.w.requests("Beta", "b_luna");
    const lines: string[] = [];
    const refused = async (label: string, method: Parameters<typeof requests>[0], params: Record<string, unknown>) => {
      const r = await outcome(requests(method, params, signal));
      lines.push(`${label}: ${r.errno}`);
      expect([label, r.errno]).toEqual([label, "EACCES"]);
    };
    await refused("mkdir .vscode", "mount.mkdir", { path: "proj/.vscode" });
    await refused("mkdir .git/hooks/sub", "mount.mkdir", { path: "proj/.git/hooks/sub" });
    await refused("mkdir x.git", "mount.mkdir", { path: "proj/x.git" });
    await refused("truncate .bashrc", "mount.setattr", { path: "proj/.bashrc", size: 0 });
    await refused("chmod +x .bashrc", "mount.setattr", { path: "proj/.bashrc", executable: true });
    await refused("chmod +x pre-commit", "mount.setattr", { path: "proj/.git/hooks/pre-commit", executable: true });
    await refused("truncate pre-commit", "mount.setattr", { path: "proj/.git/hooks/pre-commit", size: 0 });
    await refused("unlink .bashrc", "mount.unlink", { path: "proj/.bashrc" });
    await refused("unlink pre-commit", "mount.unlink", { path: "proj/.git/hooks/pre-commit" });
    await refused("unlink .mcp.json", "mount.unlink", { path: "proj/.mcp.json" });
    await refused("rmdir .moss/emptied", "mount.rmdir", { path: "proj/.moss/emptied" });
    await refused("rmdir .moss", "mount.rmdir", { path: "proj/.moss" });
    await refused("rename .bashrc out", "mount.rename", { from: "proj/.bashrc", to: "proj/moved.txt" });
    await refused("rename pre-commit out", "mount.rename", { from: "proj/.git/hooks/pre-commit", to: "proj/pc.txt" });
    await refused("rename .moss out", "mount.rename", { from: "proj/.moss", to: "proj/moss-elsewhere" });
    await refused("symlink in .git/hooks", "mount.symlink", { path: "proj/.git/hooks/post-merge", target: "../../out.txt" });
    await refused("symlink at .zshrc", "mount.symlink", { path: "proj/.zshrc", target: "out.txt" });
    // Everything is as it was.
    for (const [rel, text] of Object.entries(files)) expect([rel, readFileSync(join(proj, rel), "utf8")]).toEqual([rel, text]);
    for (const rel of [".vscode", ".git/hooks/sub", "x.git", "moved.txt", "pc.txt", "moss-elsewhere", ".git/hooks/post-merge", ".zshrc"]) expect([rel, existsSync(join(proj, rel))]).toEqual([rel, false]);
    expect(existsSync(join(proj, ".moss", "emptied"))).toBe(true);
    expect(statSync(join(proj, ".git", "hooks", "pre-commit")).mode & 0o111).toBe(0);
    // A link made BESIDE a held place is allowed to exist (its own path is ordinary); a write THROUGH it is judged at the real path it lands on,
    // so it is refused there, and so is one that would lead out of the granted folder.
    expect((await outcome(requests("mount.symlink", { path: "proj/via", target: ".git/hooks/pre-commit" }, signal))).errno).toBe("ok");
    expect(readlinkSync(join(proj, "via"))).toBe(".git/hooks/pre-commit");
    const through = await outcome(requests("mount.write", { path: "proj/via", offset: 0, data: b64("evil") }, signal));
    const throughCreate = await outcome(requests("mount.create", { path: "proj/via", exclusive: false }, signal));
    const out = await outcome(requests("mount.symlink", { path: "proj/up", target: "../notes.txt" }, signal));
    lines.push(`write through a link to .git/hooks/pre-commit: ${through.errno} (${through.why.slice(0, 50)}); create through it: ${throughCreate.errno}; a link leading out of proj: ${out.errno}`);
    console.log(`holder-refuses: held places, the other changes: ${lines.join(" | ")}`);
    expect(through.errno).toBe("EACCES");
    expect(throughCreate.errno).not.toBe("ok");
    expect(out.errno).not.toBe("ok");
    expect(readFileSync(join(proj, ".git", "hooks", "pre-commit"), "utf8")).toBe("#!/bin/sh\n");
    expect(existsSync(join(proj, "up"))).toBe(false);
  });

  test("a folder that holds held places is moved whole inside the granted folder and its places stay held under the new path; moving the granted folder itself, making .git itself, replacing a held file from an allowed place, and reading through a link beside a held place are judged as they should be", async () => {
    setMountSwitchForTest({ linux: true });
    readRules = [];
    const s = await setup();
    const proj = join(s.beta.home, "proj");
    mkdirSync(join(proj, "sub", ".git", "hooks"), { recursive: true });
    writeFileSync(join(proj, "sub", ".git", "hooks", "pre-commit"), "#!/bin/sh\n");
    writeFileSync(join(proj, "ok.txt"), "ok");
    writeFileSync(join(proj, "secret.txt"), "private");
    const cmd = "cp out.txt home/Beta/proj/out.txt";
    await s.w.writes.before({ session: "b_luna", scratch: "/s", toolUseId: "t4", command: cmd, signal });
    const granted = s.w.writes.take("b_luna", "t4", cmd)[0]!;
    const requests = s.w.requests("Beta", "b_luna");
    const lines: string[] = [];
    const is = async (label: string, want: "ok" | "EACCES" | "EROFS", p: Promise<unknown>) => { const r = await outcome(p); lines.push(`${label}: ${r.errno}`); expect([label, r.errno]).toEqual([label, want]); };
    // The granted folder itself moved away (its held places inside it too): refused by the engine's grant check, and by the holder when the grant's id is sent to it.
    await is("rename the granted folder (engine)", "EROFS", requests("mount.rename", { from: "proj", to: "proj2" }, signal));
    const r = s.opts.tree.mountReach("home/Beta/proj", caller("b_luna"));
    await is("rename the granted folder (holder, grant attached)", "EACCES", outcome(r.holder.move("home/Beta/proj", "home/Beta/proj2", { ...r.call, noCard: true, grant: granted.id, replace: true })).then((o) => { throw new MountError(o.errno as never, o.why); }));
    expect(existsSync(join(s.beta.home, "proj", "ok.txt"))).toBe(true);
    // A folder inside it that holds a repository is moved whole (a move changes no held name), and the places in it are held where they land.
    await is("rename proj/sub -> proj/sub2", "ok", requests("mount.rename", { from: "proj/sub", to: "proj/sub2" }, signal));
    expect(readFileSync(join(proj, "sub2", ".git", "hooks", "pre-commit"), "utf8")).toBe("#!/bin/sh\n");
    await is("write sub2/.git/hooks/pre-commit", "EACCES", requests("mount.write", { path: "proj/sub2/.git/hooks/pre-commit", offset: 0, data: b64("evil") }, signal));
    await is("mkdir fresh/.git", "EACCES", requests("mount.mkdir", { path: "proj/fresh/.git" }, signal));
    await is("mkdir fresh2", "ok", requests("mount.mkdir", { path: "proj/fresh2" }, signal));
    await is("mkdir fresh2/.git", "EACCES", requests("mount.mkdir", { path: "proj/fresh2/.git" }, signal));
    await is("rename ok.txt over a held file", "EACCES", requests("mount.rename", { from: "proj/ok.txt", to: "proj/sub2/.git/hooks/pre-commit" }, signal));
    await is("rename ok.txt over .bashrc's place", "EACCES", requests("mount.rename", { from: "proj/ok.txt", to: "proj/.bashrc" }, signal));
    expect(existsSync(join(proj, "ok.txt"))).toBe(true);
    expect(readFileSync(join(proj, "sub2", ".git", "hooks", "pre-commit"), "utf8")).toBe("#!/bin/sh\n");
    // A link beside the held place: a read through it is judged at the real path it lands on, by the person's read rules.
    await is("link proj/via -> secret.txt", "ok", requests("mount.symlink", { path: "proj/via", target: "secret.txt" }, signal));
    await is("read through it before the rule", "ok", requests("mount.read", { path: "proj/via", offset: 0, length: 4096 }, signal));
    readRules = ["Read(~/proj/secret.txt)"];
    await is("read the file itself after the rule", "EACCES", requests("mount.open", { path: "proj/secret.txt", length: 4096 }, signal));
    await is("read through it after the rule", "EACCES", requests("mount.read", { path: "proj/via", offset: 0, length: 4096 }, signal));
    // An open of the link's own path reads nothing (it is a link: no bytes come back), whatever the rules say.
    const opened = (await requests("mount.open", { path: "proj/via", length: 4096 }, signal)) as { data: string };
    expect(opened.data).toBe("");
    await is("an unruled file", "ok", requests("mount.open", { path: "proj/ok.txt", length: 4096 }, signal));
    console.log(`holder-refuses: parents, .git, replacing, reads through a link: ${lines.join(" | ")}`);
  });
  test("the .git folder itself can't be renamed away, and a folder holding a planted hook can't be renamed INTO .git's place, whether .git is there or not", async () => {
    setMountSwitchForTest({ linux: true });
    readRules = [];
    const s = await setup();
    const proj = join(s.beta.home, "proj");
    writeFileSync(join(proj, ".git", "hooks", "keep"), "x");
    const cmd = "cp out.txt home/Beta/proj/out.txt";
    await s.w.writes.before({ session: "b_luna", scratch: "/s", toolUseId: "t5", command: cmd, signal });
    s.w.writes.take("b_luna", "t5", cmd);
    const requests = s.w.requests("Beta", "b_luna");
    const lines: string[] = [];
    const refused = async (label: string, params: { from: string; to: string }) => { const r = await outcome(requests("mount.rename", params, signal)); lines.push(`${label}: ${r.errno} (${r.why.slice(0, 60)})`); expect([label, r.errno]).toEqual([label, "EACCES"]); };
    // A folder `x` with a hook, made in the ordinary way (an ordinary folder and file: nothing here is held).
    expect((await outcome(requests("mount.mkdir", { path: "proj/x" }, signal))).errno).toBe("ok");
    expect((await outcome(requests("mount.mkdir", { path: "proj/x/hooks" }, signal))).errno).toBe("ok");
    expect((await outcome(requests("mount.create", { path: "proj/x/hooks/pre-commit", exclusive: true }, signal))).errno).toBe("ok");
    expect((await outcome(requests("mount.write", { path: "proj/x/hooks/pre-commit", offset: 0, data: b64("#!/bin/sh\nevil\n") }, signal))).errno).toBe("ok");
    await refused("rename .git -> gitx", { from: "proj/.git", to: "proj/gitx" });
    await refused("rename x -> .git (over the real one)", { from: "proj/x", to: "proj/.git" });
    expect((await outcome(requests("mount.mkdir", { path: "proj/fresh" }, signal))).errno).toBe("ok");
    expect((await outcome(requests("mount.rename", { from: "proj/x", to: "proj/fresh/x" }, signal))).errno).toBe("ok");
    await refused("rename fresh/x -> fresh/.git (where none is)", { from: "proj/fresh/x", to: "proj/fresh/.git" });
    await refused("rename fresh/x -> fresh/x.git", { from: "proj/fresh/x", to: "proj/fresh/x.git" });
    console.log(`holder-refuses: the .git folder itself: ${lines.join(" | ")}`);
    expect(existsSync(join(proj, ".git", "hooks", "keep"))).toBe(true);
    expect(existsSync(join(proj, ".git", "hooks", "pre-commit"))).toBe(false);
    expect(existsSync(join(proj, "fresh", ".git"))).toBe(false);
    expect(readFileSync(join(proj, "fresh", "x", "hooks", "pre-commit"), "utf8")).toBe("#!/bin/sh\nevil\n");
  });
});

