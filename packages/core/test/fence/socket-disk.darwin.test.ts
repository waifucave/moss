// A bot's socket disk with the REAL `hdiutil`, on a GitHub-hosted macOS runner and nowhere else (the owner's rule: no real disk call on his Mac). On any other machine this file runs
// nothing. It prints what each step cost (`SOCKETDISK ...` lines), so the first-command budget is set from measurements, and it proves, with the real `sandbox-exec` and MOSS's own
// rendered profile, that a sandboxed command cannot detach, attach, rename or write what the disk stands on.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ATTACH_BUDGET_MS, SocketDisks, type Measure } from "../../src/fence/socket-disk/disks";
import { hdiutilOps } from "../../src/fence/socket-disk/hdiutil";
import { socketsFolder } from "../../src/fence/socket-disk/paths";
import { writeRuntimeBotProfile } from "../helpers/runtime-profile";
import { sandboxedBatch, type Step } from "./seatbelt-batch";

const runner = process.platform === "darwin" && process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_ENVIRONMENT === "github-hosted";

describe.if(runner)("the socket disk, real hdiutil, on a GitHub-hosted runner", () => {
  const base = realpathSync(mkdtempSync("/tmp/sd"));
  const H = join(base, "h"), M = join(H, ".moss"), TMP = join(base, "t");
  for (const d of [H, M, TMP]) mkdirSync(d, { recursive: true });
  const ops = hdiutilOps();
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
  const profile = (level: "automatic" | "ask-risky", root: string): string => readFileSync(writeRuntimeBotProfile({ mossHome: M, scratch, home: H, out: join(base, `p-${level}.sb`), bot: "luna", level, extraWrite: [root], unixSocketRoots: [root], allowWriteWithin: [socketsFolder(M)] }), "utf8");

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

  test("a crash leaves the disk attached; the next start detaches ONLY the recorded one; a bot's removal and a reset leave no disk and no file", async () => {
    // A stranger's disk image on the same machine stays attached through all of it.
    const strangerImg = join(base, "stranger.sparseimage"), strangerMp = join(base, "stranger-mp");
    mkdirSync(strangerMp);
    await ops.create(strangerImg, 8, "stranger");
    await ops.attach(strangerImg, strangerMp);
    try {
      const next = mk(); // the same home, a new engine: `disks`' in-memory state is the crashed one's
      const reaped = await next.reapOrphans();
      console.log(`SOCKETDISK reaped after a crash: ${reaped.join(",")}`);
      expect(reaped.sort()).toEqual(["luna", "nova"]);
      expect((await ops.attached()).some((e) => e.mountPoint.endsWith("stranger-mp"))).toBe(true);
      expect((await ops.attached()).some((e) => e.mountPoint.startsWith(join(M, "sockets")))).toBe(false);
      const again = await next.ensure("luna"); // the image is reused
      expect(again.ok).toBe(true);
      expect(measures.at(-1)!.created).toBe(false);
      await next.remove("luna");
      expect(existsSync(join(M, "socket-disks", "luna.sparseimage"))).toBe(false);
      expect(existsSync(join(M, "sockets", "luna"))).toBe(false);
      await next.ensure("nova");
      await next.removeAll();
      expect((await ops.attached()).filter((e) => e.mountPoint.startsWith(M) || e.image.startsWith(M))).toEqual([]);
      expect(existsSync(join(M, "sockets"))).toBe(false);
      expect(existsSync(join(M, "socket-disks"))).toBe(false);
      expect(readdirSync(M).filter((n) => n !== "scratch")).toEqual([]); // the bot\'s scratch folder is the profile helper\'s, not the disk\'s
    } finally {
      await ops.detach(strangerMp, true).catch(() => undefined);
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
