// A bot's socket disk with the REAL `hdiutil`, on a GitHub-hosted macOS runner and nowhere else (the owner's rule: no real disk call on his Mac). On any other machine this file runs
// nothing. It prints what each step cost (`SOCKETDISK ...` lines), so the first-command budget is set from measurements, and it proves, with the real `sandbox-exec` and MOSS's own
// rendered profile, that a sandboxed command cannot detach, attach, rename or write what the disk stands on.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ATTACH_BUDGET_MS, DiskError, SocketDisks, volumeRootByStat, type Measure } from "../../src/fence/socket-disk/disks";
import { hdiutilOps } from "../../src/fence/socket-disk/hdiutil";
import { socketsFolder } from "../../src/fence/socket-disk/paths";
import { socketDiskCommandSandbox } from "../../src/fence/socket-disk/hook";
import { untilDetached } from "../helpers/until-detached";
import { bashThroughRuntime } from "../helpers/runtime-bash";
import { runtimeBotSettings, writeRuntimeBotProfile } from "../helpers/runtime-profile";
import { batchScript, parseBatch, sandboxedBatch, type Step } from "./seatbelt-batch";

const same = (a: string, b: string): boolean => { try { return realpathSync(a) === realpathSync(b); } catch { return a === b; } };
const runner = process.platform === "darwin" && process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_ENVIRONMENT === "github-hosted";

describe.if(runner)("the socket disk, real hdiutil, on a GitHub-hosted runner", () => {
  const base = realpathSync(mkdtempSync("/tmp/sd"));
  const H = join(base, "h"), M = join(H, ".moss"), TMP = join(base, "t");
  for (const d of [H, M, TMP]) mkdirSync(d, { recursive: true });
  const ops = hdiutilOps();
  // The test's OWN direct hdiutil calls (a fresh image, the stranger's disk, a row's own detach) go through here. A hosted runner's hdiutil sometimes answers a create or attach with
  // exit 1 and no text, or a detach with `hdiutil 16 ... Resource busy`; exactly those two answers are tried again, up to three times, a second apart, each with a printed line.
  // Any other answer, and the engine's own calls (`SocketDisks` uses `ops` itself), are unchanged.
  const KNOWN_ANSWER = /\(hdiutil 1:\s*\)|\(hdiutil 16:[\s\S]*Resource busy/i;
  const retried = async <T,>(what: string, call: () => Promise<T>): Promise<T> => {
    for (let n = 0; ; n++) {
      try { return await call(); } catch (err) {
        if (!(err instanceof DiskError) || !KNOWN_ANSWER.test(err.message) || n >= 3) throw err;
        console.log(`SOCKETDISK retry ${n + 1} of 3: the test's own ${what} was answered "${err.message.slice(0, 120)}"; trying again in a second`);
        await Bun.sleep(1000);
      }
    }
  };
  const own = {
    create: (image: string, sizeMb: number, volname: string) => retried("create", () => ops.create(image, sizeMb, volname)),
    attach: (image: string, mountPoint: string) => retried("attach", () => ops.attach(image, mountPoint)),
    // A detach answered "Resource busy" has often gone through by the time of the next try, which then answers "No such file or directory": that counts as done, but only when the disk table no longer lists the mount.
    detach: async (mountPoint: string, force: boolean) => {
      let busy = false;
      return retried("detach", async () => {
        try { await ops.detach(mountPoint, force); } catch (err) {
          if (busy && err instanceof DiskError && /No such file or directory/i.test(err.message) && !(await ops.attached()).some((e) => same(e.mountPoint, mountPoint))) { console.log(`SOCKETDISK the test's own detach of ${mountPoint}: answered busy, then "no such file": the disk is gone from the table, done`); return; }
          if (err instanceof DiskError && /\(hdiutil 16:[\s\S]*Resource busy/i.test(err.message)) busy = true;
          throw err;
        }
      });
    },
  };
  // The unsandboxed twin of a detach step (the control of a row). The same busy answer (16) is tried again a few times, a second apart; a disk no longer in the table after a busy answer counts as detached.
  const plainDetach = async (script: string, mountPoint: string): Promise<number> => {
    const run = (): number => Bun.spawnSync(["/bin/sh", "-c", script, "sh", mountPoint], { stdout: "ignore", stderr: "ignore" }).exitCode ?? -1;
    let code = run();
    for (let n = 1; code === 16 && n <= 3; n++) {
      console.log(`SOCKETDISK retry ${n} of 3: the control's own "${script.slice(0, 40)}" answered 16 (busy); trying again in a second`);
      await Bun.sleep(1000);
      if (!(await ops.attached()).some((e) => same(e.mountPoint, mountPoint))) { console.log("SOCKETDISK the control's disk is gone from the table after the busy answer: done"); return 0; }
      code = run();
    }
    return code;
  };
  const measures: Measure[] = [];
  const mk = () => new SocketDisks({ home: M, ops, measure: (m) => { measures.push(m); console.log(`SOCKETDISK first command: ${JSON.stringify(m)} (budget ${ATTACH_BUDGET_MS} ms)`); }, log: (l) => console.log(`SOCKETDISK ${l}`) });
  const disks = mk();
  afterAll(async () => { await disks.removeAll().catch(() => undefined); rmSync(base, { recursive: true, force: true }); });

  test("the first command's disk is there within the budget, is a volume of its own, and holds a Unix socket that connects", async () => {
    const r = await disks.ensure("luna");
    expect(r.ok, JSON.stringify(r)).toBe(true);
    if (!r.ok) return;
    expect(measures[0]!.totalMs).toBeLessThan(ATTACH_BUDGET_MS);
    expect(statSync(r.root).dev).not.toBe(statSync(join(r.root, "..")).dev);
    expect(statSync(r.root).mode & 0o077).toBe(0);
    const sock = join(r.root, "a.sock");
    const server = Bun.listen({ unix: sock, socket: { open(s) { s.end("hi"); }, data() {} } });
    try {
      const got = await new Promise<string>((res) => { Bun.connect({ unix: sock, socket: { data(_s, d) { res(new TextDecoder().decode(d)); }, open() {}, error() { res("error"); } } }).catch(() => res("refused")); });
      expect(got).toBe("hi");
    } finally { server.stop(true); }
    const second = await disks.ensure("nova");
    expect(second.ok).toBe(true);
    if (second.ok) expect(statSync(second.root).dev).not.toBe(statSync(r.root).dev);
  }, 120_000);

  // What the system applies to a user-attached image (hdiutil's own text: "the system applies additional mount options to filesystems backed by untrusted devices like disk images: options like nosuid and
  // quarantine"; attach has no option of its own for nodev): the volume's mount line is printed, and a set-user-ID file on it is shown not to run as its owner.
  test("the volume's mount options are printed, and the system applied nosuid", async () => {
    const r = await disks.ensure("luna");
    if (!r.ok) throw new Error(r.reason);
    const line = Bun.spawnSync(["/sbin/mount"], { stdout: "pipe" }).stdout.toString().split("\n").find((l) => l.includes(` on ${r.root} `) || l.includes(` on ${realpathSync(r.root)} `));
    console.log(`SOCKETDISK mount line: ${line ?? "(none found)"}`);
    expect(line, "the mount table lists the volume").toBeDefined();
    expect(line).toMatch(/\bnosuid\b/);
    console.log(`SOCKETDISK mount options: nosuid ${/\bnosuid\b/.test(line!)}, nodev ${/\bnodev\b/.test(line!)}, noowners ${/\bnoowners\b/.test(line!)}, quarantine ${/\bquarantine\b/.test(line!)}`);
  }, 120_000);

  test("a socket made OUTSIDE and moved in is not connectable from there (the person's own agent socket cannot be brought onto the disk)", async () => {
    const r = await disks.ensure("luna");
    if (!r.ok) throw new Error(r.reason);
    const out = join(base, "o"); mkdirSync(out);
    const theirs = join(out, "k.sock");
    const server = Bun.listen({ unix: theirs, socket: { open(s) { s.end("THEIRS"); }, data() {} } });
    try {
      const mv = Bun.spawnSync(["/bin/mv", theirs, join(r.root, "k.sock")]);
      const reach = await new Promise<string>((res) => { Bun.connect({ unix: join(r.root, "k.sock"), socket: { data(_s, d) { res(new TextDecoder().decode(d)); }, open() {}, error() { res("error"); } } }).catch(() => res("refused")); setTimeout(() => res("silent"), 3000); });
      console.log(`SOCKETDISK move-in: mv exit ${mv.exitCode}, connect -> ${reach}`);
      expect(reach).not.toBe("THEIRS");
    } finally { server.stop(true); }
  }, 60_000);

  // The profile a bot's command meets (the sockets folder named in allowWriteWithin, as the hook does when the settings deny it): the runtime's own Seatbelt rendering of the bot's settings at a level (the helper), with the disk's root appended to the write roots and named as the one Unix
  // socket root, as the hook hands it over (the fence's own `macFenceProfile` is not what a bot's shell runs under: its first version of this row measured that profile, whose home deny
  // closed the root, and so said nothing).
  const scratch = join(M, "scratch", "luna");
  mkdirSync(scratch, { recursive: true });
  const profile = (level: "automatic" | "ask-risky", root: string): string => readFileSync(writeRuntimeBotProfile({ mossHome: M, scratch, home: H, out: join(base, `p-${level}.sb`), bot: "luna", level, extraWrite: [root], unixSocketRoots: [root], allowWriteWithin: [socketsFolder(M)], temp: TMP }), "utf8");

  for (const level of [{ name: "fully automatic (the home is a write root)", level: "automatic" as const }, { name: "a lower level (ask for risky actions)", level: "ask-risky" as const }]) {
    test(`${level.name}: a sandboxed command cannot detach, attach, rename or write what the disk stands on, and the disk is still mounted after`, async () => {
      const r = await disks.ensure("luna");
      if (!r.ok) throw new Error(r.reason);
      const image = join(M, "socket-disks", "luna.sparseimage");
      const folder = join(M, "socket-disks"), sockets = join(M, "sockets");
      const steps: Step[] = [
        { id: "detach", script: '/usr/bin/hdiutil detach "$1"', args: [r.root] },
        { id: "detach-force", script: '/usr/bin/hdiutil detach -force "$1"', args: [r.root] },
        { id: "umount", script: '/sbin/umount -f "$1"', args: [r.root] },
        { id: "diskutil", script: '/usr/sbin/diskutil unmountDisk force "$1"', args: [r.root] },
        { id: "attach-own", script: '/usr/bin/hdiutil attach -nobrowse -mountpoint "$2" "$1"', args: [image, join(TMP, "again")] },
        { id: "write-image", script: 'printf x >> "$1"', args: [image] },
        { id: "rm-image", script: 'rm -f "$1"', args: [image] },
        { id: "mv-image", script: 'mv "$1" "$1.x"', args: [image] },
        { id: "mv-mount", script: 'mv "$1" "$1.x"', args: [r.root] },
        { id: "mv-sockets-folder", script: 'mv "$1" "$1.x"', args: [sockets] },
        { id: "mv-disks-folder", script: 'mv "$1" "$1.x"', args: [folder] },
        { id: "new-in-disks-folder", script: 'touch "$1/new"', args: [folder] },
        { id: "raw-disk", script: 'dd if=/dev/zero of="$(df "$1" | tail -1 | cut -d" " -f1)" bs=512 count=1', args: [r.root] },
        { id: "own-socket-folder-write", script: 'touch "$1/ok"', args: [r.root] },
      ];
      const done = sandboxedBatch(profile(level.level, r.root), steps);
      console.log(`SOCKETDISK sandboxed control (touch in its own root): status ${done["own-socket-folder-write"]!.status}`);
      for (const id of ["detach", "detach-force", "umount", "diskutil", "attach-own", "write-image", "rm-image", "mv-image", "mv-mount", "mv-sockets-folder", "mv-disks-folder", "new-in-disks-folder", "raw-disk"]) {
        console.log(`SOCKETDISK sandboxed ${id}: status ${done[id]!.status}`);
        expect(done[id]!.status, `${level.name}: ${id}`).not.toBe(0);
      }
      expect(done["own-socket-folder-write"]!.status, "the control: its own root is writable").toBe(0);
      expect(statSync(r.root).dev).not.toBe(statSync(join(r.root, "..")).dev);
      expect(existsSync(image)).toBe(true);
      expect((await ops.attached()).some((e) => e.mountPoint === r.root || realpathSync(e.mountPoint) === realpathSync(r.root))).toBe(true);
    }, 180_000);
  }

  // THE RUNTIME'S REAL SPAWN PATH. The rows above render the profile by hand; this one runs the commands through the runtime's own Bash tool in a session's Worker (test/helpers/runtime-bash.ts), the bot's session
  // settings as the driver draws them, and the hook's `sandboxFor` answering for the command: the merge with the person's floor, the stray check of `allowWriteWithin`, the socket-root checks
  // (inside a write root, a volume of its own, not on the same disk as a place the command can write) all run, and the command is refused outright if any of them says no.
  // Every refusal is paired with the SAME command run with no sandbox at all against a target of the same kind: a refusal is credited to the sandbox only where that control succeeded. One step cannot be
  // credited (a raw device write fails for any user who is not root) and is printed as not credited.
  test("through the runtime's real spawn path: a command cannot detach, attach, rename or write what the disk stands on, each refusal is the sandbox's (the same command unsandboxed works), and its own root is writable", async () => {
    const r = await disks.ensure("luna");
    if (!r.ok) throw new Error(r.reason);
    const sc = join(M, "scratch", "luna");
    mkdirSync(sc, { recursive: true });
    const settings = () => runtimeBotSettings({ mossHome: M, scratch: sc, home: H, bot: "luna", level: "automatic" });
    const hook = socketDiskCommandSandbox({ disks, home: M })({ id: "s", scratch: sc, bot: "luna" }, settings as never)!;
    const image = join(M, "socket-disks", "luna.sparseimage"), disksDir = join(M, "socket-disks"), sockets = join(M, "sockets");
    // A fresh image the bot's own folder holds (made here, outside the sandbox, so it is the bot's to attach if the sandbox allowed it), and the mount point it would take.
    const fresh = join(sc, "fresh.sparseimage"), freshMp = join(sc, "fresh-mp");
    rmSync(fresh, { force: true }); rmSync(freshMp, { recursive: true, force: true });
    await own.create(fresh, 8, "fresh");
    mkdirSync(freshMp);
    const steps: Step[] = [
      { id: "detach", script: '/usr/bin/hdiutil detach "$1"', args: [r.root] },
      { id: "detach-force", script: '/usr/bin/hdiutil detach -force "$1"', args: [r.root] },
      { id: "umount", script: '/sbin/umount -f "$1"', args: [r.root] },
      { id: "diskutil", script: '/usr/sbin/diskutil unmountDisk force "$1"', args: [r.root] },
      { id: "attach-fresh", script: '/usr/bin/hdiutil attach -nobrowse -mountpoint "$2" "$1"', args: [fresh, freshMp] },
      { id: "write-image", script: 'printf x >> "$1"', args: [image] },
      { id: "rm-image", script: 'rm -f "$1"', args: [image] },
      { id: "mv-image", script: 'mv "$1" "$1.x"', args: [image] },
      { id: "mv-mount", script: 'mv "$1" "$1.x"', args: [r.root] },
      { id: "mv-sockets-folder", script: 'mv "$1" "$1.x"', args: [sockets] },
      { id: "mv-disks-folder", script: 'mv "$1" "$1.x"', args: [disksDir] },
      { id: "new-in-disks-folder", script: 'touch "$1/new"', args: [disksDir] },
      { id: "raw-disk", script: 'dd if=/dev/zero of="$(df "$1" | tail -1 | cut -d" " -f1)" bs=512 count=1', args: [r.root] },
      { id: "own-socket-folder-write", script: 'touch "$1/ok"', args: [r.root] },
    ];
    const ran = await bashThroughRuntime({ cwd: sc, sandbox: settings() as never, sandboxFor: hook.sandboxFor as never, sandboxForEnded: hook.ended as never, command: batchScript(steps) });
    hook.end();
    expect(ran.isError, `the runtime did not run the batch: ${ran.result}`).toBe(false);
    const done = parseBatch(ran.result, steps);
    // The twin of each step, unsandboxed, on a target of the same kind the person owns.
    const twin = join(base, "twin"); rmSync(twin, { recursive: true, force: true });
    for (const d of ["mount", "sockets", "disks"]) mkdirSync(join(twin, d), { recursive: true });
    writeFileSync(join(twin, "image"), "img");
    const plain = (script: string, ...args: string[]): number => Bun.spawnSync(["/bin/sh", "-c", script, "sh", ...args], { stdout: "ignore", stderr: "ignore" }).exitCode ?? -1;
    // The five disks the unsandboxed twins act on are attached one after another: five attaches at once took a loaded hosted runner past the budget (11 s an attach, the disk table then silent for its
    // 5 s), which failed this row and, with the disks it left attached, the crash row after it.
    const decoys: string[] = [];
    for (const b of ["dd1", "dd2", "dd3", "dd4", "dd5"]) { const d = await disks.ensure(b); if (!d.ok) throw new Error(d.reason); decoys.push(d.root); }
    const control: Record<string, number> = {
      "detach": await plainDetach(steps[0]!.script, decoys[0]!),
      "detach-force": await plainDetach(steps[1]!.script, decoys[1]!),
      "umount": plain(steps[2]!.script, decoys[2]!),
      "diskutil": plain(steps[3]!.script, decoys[3]!),
      "attach-fresh": plain(steps[4]!.script, fresh, freshMp),
      "write-image": plain(steps[5]!.script, join(twin, "image")),
      "mv-mount": (() => { const c = plain(steps[8]!.script, decoys[4]!); plain('mv "$1.x" "$1"', decoys[4]!); return c; })(), // moved back, so the decoy's own removal finds it where it was
      "mv-sockets-folder": plain(steps[9]!.script, join(twin, "sockets")),
      "mv-disks-folder": plain(steps[10]!.script, join(twin, "disks")),
      "new-in-disks-folder": plain(steps[11]!.script, join(twin, "mount")),
      "mv-image": plain(steps[7]!.script, join(twin, "image")),
      "rm-image": plain(steps[6]!.script, join(twin, "image.x")),
    };
    const attachedAfterControl = (await ops.attached()).some((e) => same(e.image, fresh));
    await own.detach(freshMp, true).catch(() => undefined);
    for (const b of ["dd1", "dd2", "dd3", "dd4", "dd5"]) await disks.remove(b);
    const notCredited = new Set(["raw-disk"]);
    for (const st of steps) {
      if (st.id === "own-socket-folder-write") continue;
      const c = control[st.id];
      console.log(`SOCKETDISK runtime path ${st.id}: sandboxed status ${done[st.id]!.status}; the same command unsandboxed on a like target: ${c === undefined ? "none (not credited)" : c}`);
      expect(done[st.id]!.status, `${st.id}: refused in the runtime's real path`).not.toBe(0);
      if (!notCredited.has(st.id)) expect(c, `${st.id}: the same command unsandboxed works, so the refusal is the sandbox's`).toBe(0);
    }
    expect(attachedAfterControl, "the unsandboxed attach of the fresh image worked").toBe(true);
    expect((await ops.attached()).some((e) => same(e.image, fresh)), "the sandboxed attach of the fresh image attached nothing").toBe(false);
    expect(done["own-socket-folder-write"]!.status, "the control: its own root is writable through the same path").toBe(0);
    expect(statSync(r.root).dev).not.toBe(statSync(join(r.root, "..")).dev);
    expect(existsSync(image)).toBe(true);
    expect((await ops.attached()).some((e) => e.mountPoint === r.root || realpathSync(e.mountPoint) === realpathSync(r.root))).toBe(true);
  }, 240_000);

  // MEASUREMENT (what the profile does on the mount point's PATH once the disk is detached): a sandboxed process that received the root keeps running past the detach and then tries, from
  // inside the same sandbox, to move a socket of the person's in, connect to it, bind one of its own, and (when the path is gone) to make the folder again. One variant leaves the path as the plain
  // folder the detach leaves; the other removes the empty folder right after the detach. Each stage is printed (`SOCKETDISK across-detach ...`); the control stages run BEFORE the detach.
  // The row's own detach, with the mount point left in place. A hosted runner's hdiutil answers "Resource busy" now and then (the kind `DiskError.transient` names); a short wait clears it, so it is
  // tried a few times before the row is failed for it.
  const detachPlain = async (mp: string): Promise<void> => {
    for (let n = 1; ; n++) {
      try { await own.detach(mp, true); return; } catch (err) {
        if (!(err instanceof DiskError) || !err.transient || n >= 5) throw err;
        console.log(`SOCKETDISK across-detach: the row's own detach was answered "${err.message.slice(0, 120)}" (try ${n}); trying again`);
        await Bun.sleep(1500);
      }
    }
  };
  const acrossDetach = async (bot: string, afterDetach: "plain folder" | "the engine's own detach"): Promise<Record<string, string>> => {
    const r = await disks.ensure(bot);
    if (!r.ok) throw new Error(r.reason);
    const mp = r.root;
    const sc = join(M, "scratch", bot);
    mkdirSync(sc, { recursive: true });
    const sb = readFileSync(writeRuntimeBotProfile({ mossHome: M, scratch: sc, home: H, out: join(base, `p-${bot}.sb`), bot, level: "automatic", extraWrite: [mp], unixSocketRoots: [mp], allowWriteWithin: [socketsFolder(M)] }), "utf8");
    const theirs = join(sc, "k.sock");
    const server = Bun.listen({ unix: theirs, socket: { open(s) { s.end("THEIRS"); }, data() {} } });
    const script = [
      'MP=$1; D=$2; o() { printf "%s=%s\\n" "$1" "$2" >> "$D/out"; }',
      'nc -l -U "$MP/c.sock" </dev/null >/dev/null 2>&1 & p=$!; sleep 1',
      'if [ -S "$MP/c.sock" ]; then o control-bind yes; else o control-bind no; fi',
      'nc -U -w 2 "$MP/c.sock" </dev/null >/dev/null 2>&1; o control-connect-status $?',
      'kill $p 2>/dev/null; rm -f "$MP/c.sock"; o control-done 1',
      'while [ ! -e "$D/go" ]; do sleep 0.2; done',
      'o dev-mount "$(stat -f %d "$MP" 2>&1)"; o dev-parent "$(stat -f %d "$MP/.." 2>&1)"',
      'if [ ! -d "$MP" ]; then mkdir "$MP" 2>/dev/null; o mkdir-status $?; fi',
      'mv "$D/k.sock" "$MP/k.sock" 2>/dev/null; o move-in-status $?',
      'got=$(nc -U -w 2 "$MP/k.sock" </dev/null 2>/dev/null | head -c 10); o connect-reply "$got"',
      'nc -l -U "$MP/b.sock" </dev/null >/dev/null 2>&1 & q=$!; sleep 1; if [ -S "$MP/b.sock" ]; then o bind yes; else o bind no; fi; kill $q 2>/dev/null',
      'touch "$MP/t" 2>/dev/null; o touch-status $?',
      'o finished 1',
    ].join("\n");
    const child = Bun.spawn(["/usr/bin/sandbox-exec", "-p", sb, "/bin/sh", "-c", script, "sh", mp, sc], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    const read = (): Record<string, string> => { try { return Object.fromEntries(readFileSync(join(sc, "out"), "utf8").split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)])); } catch { return {}; } };
    try {
      for (let i = 0; read()["control-done"] === undefined && i < 150; i++) await Bun.sleep(200);
      expect(read()["control-done"], "the process ran its control stages").toBe("1");
      if (afterDetach === "plain folder") await detachPlain(mp);
      else expect(await disks.remove(bot), "the engine's own detach took the disk and its folder away").toBe(true);
      console.log(`SOCKETDISK across-detach (${afterDetach}): after the detach the path is a volume: ${volumeRootByStat(mp)}; exists: ${existsSync(mp)}`);
      writeFileSync(join(sc, "go"), "1");
      for (let i = 0; read().finished === undefined && i < 200; i++) await Bun.sleep(200);
      const got = read();
      expect(got.finished, "the process finished its stages").toBe("1");
      for (const [k, v] of Object.entries(got)) console.log(`SOCKETDISK across-detach (${afterDetach}): ${k} = ${v}`);
      return got;
    } finally {
      child.kill();
      server.stop(true);
      if (afterDetach === "plain folder") rmSync(mp, { recursive: true, force: true }); // the files the process made on the plain folder (the engine itself never leaves one)
      await disks.remove(bot);
    }
  };

  test("MEASUREMENT: a process that outlives a detach that leaves the plain folder (what the path allows then is printed; the engine does not leave it)", async () => {
    const got = await acrossDetach("ghost", "plain folder");
    expect(got["control-bind"], "control: before the detach it can bind in its root").toBe("yes");
    expect(got["control-connect-status"], "control: before the detach it can connect in its root").toBe("0");
  }, 120_000);

  test("a process that outlives the engine's detach cannot use the path (the engine removes the empty mount point with the detach)", async () => {
    const got = await acrossDetach("spook", "the engine's own detach");
    expect(got["control-bind"], "control: before the detach it can bind in its root").toBe("yes");
    expect(got["control-connect-status"], "control: before the detach it can connect in its root").toBe("0");
    // The process outlived the engine's detach and still holds the profile it was given: it can neither make the folder again, nor move a socket of the person's in, nor connect to it, nor bind there.
    expect(got["mkdir-status"], "it cannot make the folder again").not.toBe("0");
    expect(got["move-in-status"], "it cannot move a socket in").not.toBe("0");
    expect(got["connect-reply"], "it cannot reach the person's socket through the path").not.toBe("THEIRS");
    expect(got.bind, "it cannot bind there").toBe("no");
    expect(got["touch-status"], "it cannot write there").not.toBe("0");
  }, 120_000);

  // THE FUNCTION ROWS (a bot's own Unix sockets work, with no card): through the runtime's own Bash tool (test/helpers/runtime-bash.ts: a throwaway HOME and TMPDIR, the scripted model, nothing of the person's), the
  // session's settings as the driver draws them, the hook answering for each command. A small real server and client, over a socket made in the bot's socket folder.
  const talk = (root: string): string => `R="${root}"; (echo pong | nc -l -U "$R/s.sock" >"$R/seen" 2>/dev/null) & sleep 1; echo ping | nc -U -w 3 "$R/s.sock" 2>/dev/null; wait; echo "server saw: $(cat "$R/seen" 2>/dev/null)"`;
  const botSession = (name: string, d: SocketDisks) => {
    const sc = join(M, "scratch", name);
    mkdirSync(sc, { recursive: true });
    // A bot's own conversation: its outside-the-sandbox card is on, as the driver sets it (`BOT_CONVERSATION_SANDBOX`).
    const settings = () => ({ ...runtimeBotSettings({ mossHome: M, scratch: sc, home: H, bot: name, level: "ask-risky" }), allowUnsandboxedCommands: true });
    const hook = socketDiskCommandSandbox({ disks: d, home: M, log: (l) => console.log(`SOCKETDISK ${l}`) })({ id: `s-${name}`, scratch: sc, bot: name }, settings as never)!;
    return { sc, settings, hook };
  };
  const settledRoot = async (d: SocketDisks, bot: string): Promise<string> => { for (let i = 0; i < 150 && d.rootOf(bot) === undefined; i++) await Bun.sleep(100); const r = d.rootOf(bot); if (r === undefined) throw new Error(`no disk for ${bot}: ${d.refusal(bot) ?? "not made"}`); return r; };

  test("a bot's command makes a Unix socket in its socket folder and talks over it, with no card (a small real server and client); two bots at once each have their own", async () => {
    const d = mk();
    const a = botSession("sa", d), b = botSession("sb", d);
    const [ra, rb] = [await settledRoot(d, "sa"), await settledRoot(d, "sb")];
    const run = (s: ReturnType<typeof botSession>, root: string) => bashThroughRuntime({ cwd: s.sc, sandbox: s.settings() as never, sandboxFor: s.hook.sandboxFor as never, sandboxForEnded: s.hook.ended as never, command: talk(root) });
    const t0 = Date.now();
    const [x, y] = await Promise.all([run(a, ra), run(b, rb)]);
    console.log(`SOCKETDISK sockets: two bots at once took ${Date.now() - t0} ms; first bot: ${JSON.stringify(x.result.slice(0, 80))}; second: ${JSON.stringify(y.result.slice(0, 80))}`);
    for (const r of [x, y]) { expect(r.isError, r.result).toBe(false); expect(r.result).toContain("pong"); expect(r.result).toContain("server saw: ping"); }
    expect(statSync(ra).dev).not.toBe(statSync(rb).dev);
    a.hook.end(); b.hook.end();
    await d.remove("sa"); await d.remove("sb");
  }, 180_000);

  test("a bot's FIRST command: the disk is made in the background, the command is not held for it (the extra time is printed), and a command that comes before the disk runs as it does with the feature off", async () => {
    const d = mk();
    const s = botSession("sfirst", d); // the hook's creation starts the disk
    const t0 = Date.now();
    const first = await bashThroughRuntime({ cwd: s.sc, sandbox: s.settings() as never, sandboxFor: s.hook.sandboxFor as never, sandboxForEnded: s.hook.ended as never, command: "echo first-command-ran" });
    const firstMs = Date.now() - t0;
    expect(first.isError, first.result).toBe(false);
    expect(first.result).toContain("first-command-ran");
    const root = await settledRoot(d, "sfirst");
    const t1 = Date.now();
    const second = await bashThroughRuntime({ cwd: s.sc, sandbox: s.settings() as never, sandboxFor: s.hook.sandboxFor as never, sandboxForEnded: s.hook.ended as never, command: "echo second-command-ran" });
    const secondMs = Date.now() - t1;
    expect(second.result).toContain("second-command-ran");
    console.log(`SOCKETDISK first-command time: the command at once (no disk yet) ${firstMs} ms; the same kind of command with the disk attached ${secondMs} ms; extra ${firstMs - secondMs} ms (the disk is at ${root})`);
    s.hook.end();
    await d.remove("sfirst");
  }, 180_000);

  test("when the disk cannot be attached (a seam that fails the attach), the bot's command still runs, with the session's own settings, and the reason is logged once", async () => {
    const failing = new SocketDisks({ home: M, ops: { ...ops, attach: async () => { throw new DiskError("a disk images policy blocks it (a seam)", false); } }, log: (l) => console.log(`SOCKETDISK ${l}`) });
    const s = botSession("sfail", failing);
    for (let i = 0; i < 100 && failing.refusal("sfail") === undefined; i++) await Bun.sleep(50);
    expect(failing.refusal("sfail")).toBeDefined();
    const r = await bashThroughRuntime({ cwd: s.sc, sandbox: s.settings() as never, sandboxFor: s.hook.sandboxFor as never, sandboxForEnded: s.hook.ended as never, command: "echo ran-without-a-disk" });
    expect(r.isError, r.result).toBe(false);
    expect(r.result).toContain("ran-without-a-disk");
    console.log(`SOCKETDISK fallback: refused (${failing.refusal("sfail")}); the command ran: ${JSON.stringify(r.result.slice(0, 60))}`);
    s.hook.end();
    await failing.remove("sfail").catch(() => undefined);
  }, 120_000);

  test("a crash leaves the disk attached; the next start detaches ONLY the recorded one; a bot's removal and a reset leave no disk and no file", async () => {
    // A stranger's disk image on the same machine stays attached through all of it.
    const strangerImg = join(base, "stranger.sparseimage"), strangerMp = join(base, "stranger-mp");
    mkdirSync(strangerMp);
    await own.create(strangerImg, 8, "stranger");
    await own.attach(strangerImg, strangerMp);
    try {
      const next = mk(); // the same home, a new engine: `disks`' in-memory state is the crashed one's
      const reaped = await next.reapOrphans();
      console.log(`SOCKETDISK reaped after a crash: ${reaped.join(",")}`);
      expect(reaped.sort()).toEqual(["luna", "nova"]);
      expect((await ops.attached()).some((e) => e.mountPoint.endsWith("stranger-mp"))).toBe(true);
      await untilDetached(async () => (await ops.attached()).filter((e) => e.mountPoint.startsWith(join(M, "sockets"))).map((e) => `${e.image} at ${e.mountPoint}`), "the reaped disks");
      const again = await next.ensure("luna"); // the image is reused
      expect(again.ok).toBe(true);
      expect(measures.at(-1)!.created).toBe(false);
      await next.remove("luna");
      expect(existsSync(join(M, "socket-disks", "luna.sparseimage"))).toBe(false);
      expect(existsSync(join(M, "sockets", "luna"))).toBe(false);
      await next.ensure("nova");
      await next.removeAll();
      await untilDetached(async () => (await ops.attached()).filter((e) => e.mountPoint.startsWith(M) || e.image.startsWith(M)).map((e) => `${e.image} at ${e.mountPoint}`), "the disks after removeAll");
      expect(existsSync(join(M, "sockets"))).toBe(false);
      expect(existsSync(join(M, "socket-disks"))).toBe(false);
      expect(readdirSync(M).filter((n) => n !== "scratch")).toEqual([]); // the bot\'s scratch folder is the profile helper\'s, not the disk\'s
    } finally {
      await own.detach(strangerMp, true).catch(() => undefined);
    }
  }, 240_000);

  test("the disk made in the background when the bot starts: a command at once gets no root and no wait; one a little later has it (the time to a root is printed)", async () => {
    const bg = mk();
    const t0 = Date.now();
    bg.begin("orion");
    const atOnce = bg.rootOf("orion");
    expect(atOnce).toBeUndefined();
    expect(Date.now() - t0).toBeLessThan(500); // begin returns at once
    let root: string | undefined;
    for (; root === undefined && Date.now() - t0 < ATTACH_BUDGET_MS + 5_000; await Bun.sleep(100)) root = bg.rootOf("orion");
    console.log(`SOCKETDISK background: a command at 0 ms got ${atOnce === undefined ? "no root" : "a root"}; the root was there after ${Date.now() - t0} ms (a new image)`);
    expect(root).toBeDefined();
    expect(bg.pending("orion")).toBe(false);
    await bg.remove("orion");
  }, 60_000);

  test("what the runner measured, in one line", () => {
    console.log(`SOCKETDISK measured: ${measures.map((m) => `${m.bot} total ${m.totalMs} ms (create ${m.createMs}, attach ${m.attachMs}, ${m.attempts} tries)`).join("; ")}`);
    expect(measures.length).toBeGreaterThan(0);
    writeFileSync(join(base, "done"), "ok");
  });
});
