// The mount probe on macOS and Linux (spikes/fs-mount-probe/README.md). Runs as the runner, which
// starts every server, mount and workload as FSP_ACTOR: a standard account the job created, with no
// admin group and no sudo. The runner's own sudo is used only to look (logs, TCC, other users' view),
// to freeze or kill the stand-in server, and on Linux to label a run whose sysctl it changed.
//
// Layout, as MOSS would have it: the bot's scratch is <home>/.moss-sim/scratch/bot1, and another
// computer's files appear at its home/<Computer> (where `home/Studio/...` already resolves as a
// relative path). The stand-in "other computer" is FSP_FAR, a folder on a separate volume (a RAM disk
// on macOS, a tmpfs on Linux), so the runner's own disk shows only what the mechanism keeps locally.
import path from "node:path";
import { ACTOR, announced, bg, brief, ctl, env, fact, sh, sleep, step, type As, type Bg, type Done } from "./lib";

const MAC = process.platform === "darwin";
const BIN = env("FSP_BIN");
const FAR = env("FSP_FAR");
const HOMEA = env("FSP_ACTOR_HOME");
const SCRATCH = `${HOMEA}/.moss-sim/scratch/bot1`;
const HOMES = `${SCRATCH}/home`;
const MNT = `${HOMES}/Studio`;
const MNT2 = `${HOMES}/Laptop`;
const ONLY = (process.env.FSP_ONLY ?? "").split(",").filter(Boolean);
const want = (s: string) => ONLY.length === 0 || ONLY.includes(s);

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

// ---------------------------------------------------------------------------------------------
// The far computer's fixture.

async function fixture(): Promise<void> {
  const r = await sh([
    `set -e; cd ${q(FAR)}; mkdir -p dir1000 small repo fresh/d`,
    `head -c 209715200 /dev/urandom > big200; head -c 1048576 /dev/urandom > one1m; head -c 4194304 /dev/urandom > SLOW.bin`,
    `mkdir -p locked && echo x > locked/x.txt && chmod 555 locked`,
    `echo hi > stat.txt; for f in fresh fresh2 fresh3 fresh4 fresh5; do mkdir -p $f/d; echo fresh > $f/s.txt; head -c 1048576 /dev/urandom > $f/r.bin; touch $f/d/x; done`,
    `for i in $(seq 1 1000); do : > dir1000/f$i; done`,
    `for d in $(seq 1 20); do mkdir -p small/d$d; for i in $(seq 1 100); do printf 'line %s\\nneedle %s\\n' $i $d > small/d$d/f$i.txt; done; done`,
    `cd repo && git init -q && for i in $(seq 1 200); do echo $i > f$i.txt; done && git add . && git -c user.email=p@e -c user.name=p commit -qm init`,
    `cd ${q(FAR)} && du -sk . && ls`,
  ].join("\n"), { as: "actor", timeoutMs: 300_000 });
  fact("fixture", brief(r));
}

// ---------------------------------------------------------------------------------------------
// Local disk: what stays on the runner's own disk (the coordinator's pass/fail rule).

async function freeKB(): Promise<number> {
  const r = await sh(`df -k ${q(HOMEA)} | tail -1`, { timeoutMs: 15_000 });
  const cols = r.out.trim().split(/\s+/);
  return Number(cols[3]);
}

const CACHE_ROOTS = MAC
  ? ["/private/var/folders", "/private/tmp", "/Library/Caches", "/private/var/db", HOMEA, "/Users/runner/Library/Caches"]
  : ["/tmp", "/var/tmp", "/var/cache", HOMEA, "/root"];

async function newBigFiles(marker: string): Promise<string[]> {
  const r = await sh(`find ${CACHE_ROOTS.map(q).join(" ")} -xdev -type f -newer ${q(marker)} -size +1024k -exec ls -ln {} + 2>/dev/null | awk '{print $5, $NF}' | sort -rn | head -20`,
    { as: "root", timeoutMs: 120_000 });
  return r.out.trim().split("\n").filter(Boolean);
}

/** The storage flow on a fresh mount at `m`: 1 MiB from the middle, 200 MB end to end, grep -r over 2,000
 *  files, a 200 MB write, then unmount. For each: the server's bytes, the local free space's change and any
 *  new file over 1 MiB in the places an OS client could cache to. */
async function storage(label: string, m: string, server: { ctl: number; kind: "nfs" | "fuse" | "dav" }, unmount: () => Promise<Done>): Promise<void> {
  const noise1 = await freeKB();
  await sleep(5000);
  const noise2 = await freeKB();
  const marker = `/tmp/fsprobe-marker-${label}`;
  await sh(`touch ${marker}`, { as: "root" });
  await sleep(1100);
  const base = await freeKB();
  const out: Record<string, unknown> = { noiseKB: noise2 - noise1, baseFreeKB: base };
  const served = async () => {
    const s = await ctl(server.ctl, "/stats");
    return server.kind === "dav" ? { sent: s.sentBytes, got: s.gotBytes, requests: s.requests, methods: s.methods, last: (s.last ?? []).slice(-6) } : { read: s.readBytes, wrote: s.writeBytes, ops: s.ops };
  };
  const stepOf = async (name: string, cmd: string, timeoutMs = 600_000) => {
    await ctl(server.ctl, "/reset", true);
    const r = await sh(cmd, { as: "actor", timeoutMs });
    await sh("sync", { timeoutMs: 30_000 });
    const free = await freeKB();
    out[name] = { run: brief(r, 160), served: await served(), localDeltaMB: Math.round((base - free) / 1024), newBigFiles: await newBigFiles(marker) };
    fact(`${label}.storage.${name}`, out[name]);
  };
  await stepOf("read1MiBMiddle", `python3 -c 'f=open("${m}/big200","rb");f.seek(100<<20);print(len(f.read(1<<20)))'`);
  await stepOf("read200MB", `cat ${q(m)}/big200 | wc -c`);
  await stepOf("grep2000", `grep -r -l needle ${q(m)}/small | wc -l`);
  await stepOf("write200MB", `head -c 209715200 /dev/urandom > ${q(m)}/w200 && ls -l ${q(m)}/w200 ${q(FAR)}/w200`);
  await stepOf("removeWritten", `rm -f ${q(m)}/w200; ls ${q(FAR)}`);
  const u = await unmount();
  await sleep(2000);
  out.afterUnmount = { unmount: brief(u), localDeltaMB: Math.round((base - (await freeKB())) / 1024), newBigFiles: await newBigFiles(marker) };
  fact(`${label}.storage.afterUnmount`, out.afterUnmount);
}

// ---------------------------------------------------------------------------------------------
// Cost (fact 5).

const WORKLOADS = ["stat", "readdir1000", "read1m", "grep2000", "gitstatus"];

async function cost(label: string, m: string, srvCtl: number, delayMs: number, timeoutMs: number): Promise<void> {
  const rows: Record<string, unknown> = {};
  for (const w of WORKLOADS) {
    for (const pass of ["cold", "warm"]) {
      await ctl(srvCtl, "/reset", true);
      const r = await sh(`python3 ${BIN}/bench.py ${q(m)} ${w}`, { as: "actor", timeoutMs });
      const s = await ctl(srvCtl, "/stats");
      let parsed: any = {};
      try { parsed = JSON.parse(r.out.trim().split("\n").pop()!); } catch {}
      rows[`${w}.${pass}`] = r.timedOut ? { ms: `>${timeoutMs}`, timedOut: true, opsSoFar: s.ops } : { ms: parsed.ms, ok: parsed.ok, note: parsed.note, ops: s.ops };
      if (r.timedOut) break;
    }
  }
  fact(`${label}.cost.delay${delayMs}ms`, rows);
}

async function costLocal(): Promise<void> {
  const rows: Record<string, unknown> = {};
  for (const w of WORKLOADS) {
    for (const pass of ["cold", "warm"]) {
      const r = await sh(`python3 ${BIN}/bench.py ${q(FAR)} ${w}`, { as: "actor", timeoutMs: 120_000 });
      try { rows[`${w}.${pass}`] = JSON.parse(r.out.trim().split("\n").pop()!).ms; } catch { rows[`${w}.${pass}`] = brief(r); }
    }
  }
  fact("local.cost", rows);
}

// ---------------------------------------------------------------------------------------------
// Failure (fact 3): a frozen server (SIGSTOP: alive, socket open, never answers, like a silent link
// before it is noticed) under processes blocked in it, and what everything else on the computer sees.

interface Obs { as: As; name: string; cmd: string }

async function freeze(label: string, o: {
  pid: number; holdMs: number; blocked: Obs[]; observers: Obs[]; ticks: number[]; afterHold: "resume" | "kill";
  recover: Obs[]; inside?: (cmd: string) => string;
}): Promise<void> {
  const t0 = performance.now();
  const at = () => Math.round(performance.now() - t0);
  await sh(`kill -STOP ${o.pid}`, { as: "root" });
  fact(`${label}.frozenAt`, new Date().toISOString());
  const blocked = o.blocked.map((b) => ({ ...b, h: bg(b.cmd, b.as) }));
  const timeline: unknown[] = [];
  for (const tick of o.ticks) {
    const wait = tick - at();
    if (wait > 0) await sleep(wait);
    const runs = o.observers.map(async (ob) => {
      const r = await sh(ob.cmd, { as: ob.as, timeoutMs: 4000 });
      return { t: tick, obs: ob.name, as: ob.as, result: r.timedOut ? "HUNG>4s" : `rc=${r.code} ${r.ms}ms`, out: r.out.trim().slice(0, 100) };
    });
    timeline.push(...(await Promise.all(runs)));
    timeline.push({ t: tick, blocked: blocked.map((b) => ({ name: b.name, done: b.h.done ? `rc=${b.h.done.code} after ${b.h.done.ms}ms: ${b.h.done.out.trim().slice(0, 100)}` : "still blocked" })) });
  }
  fact(`${label}.timeline`, timeline);
  const holdLeft = o.holdMs - at();
  if (holdLeft > 0) await sleep(holdLeft);
  const tEnd = at();
  await sh(`kill -${o.afterHold === "resume" ? "CONT" : "KILL"} ${o.pid}`, { as: "root" });
  await sleep(5000);
  fact(`${label}.after${o.afterHold === "resume" ? "Resume" : "Kill"}`, {
    atMs: tEnd,
    blocked: blocked.map((b) => ({ name: b.name, result: b.h.done ? { code: b.h.done.code, endedAtMs: b.h.done.ms, out: b.h.done.out.trim().slice(0, 160) } : "still blocked 5 s later" })),
  });
  const rec: unknown[] = [];
  for (const r of o.recover) {
    const d = await sh(r.cmd, { as: r.as, timeoutMs: 30_000 });
    rec.push({ step: r.name, as: r.as, ...brief(d, 200) });
  }
  fact(`${label}.recover`, rec);
  await sleep(2000);
  fact(`${label}.blockedFinally`, blocked.map((b) => ({ name: b.name, result: b.h.done ? `rc=${b.h.done.code} after ${b.h.done.ms}ms` : "still blocked" })));
  for (const b of blocked) if (!b.h.done) b.h.kill(9);
  if (!MAC) fact(`${label}.stuckD`, brief(await sh(`ps -eo pid,stat,wchan:32,comm | awk '$2 ~ /^D/'`, { timeoutMs: 10_000 })));
  else fact(`${label}.stuckU`, brief(await sh(`ps -axo pid,stat,comm | awk '$2 ~ /^U/'`, { timeoutMs: 10_000 })));
}

// ---------------------------------------------------------------------------------------------
// macOS

const NFS_SAFE = "soft,intr,timeo=20,retrans=2,deadtimeout=10,dumbtimer,locallocks,nobrowse,noresvport,noexec,nosuid,nodev,rdirplus,actimeo=1";

async function nfsUp(opts: string, mnt = MNT, delayMs = 0, as: As = "actor"): Promise<{ srv: Bg; a: any; mount: Done }> {
  const { h, a } = await announced(`exec ${BIN}/nfsd -root ${q(FAR)} -delay ${delayMs}ms`, as);
  const mount = await sh(`mkdir -p ${q(mnt)} && /sbin/mount_nfs -o vers=3,tcp,port=${a.port},mountport=${a.port},${opts} 127.0.0.1:${a.export} ${q(mnt)}`, { as, timeoutMs: 30_000 });
  return { srv: h, a, mount };
}

async function nfsDown(s: { a: any }, mnt = MNT, as: As = "actor"): Promise<Done> {
  let d = await sh(`/sbin/umount ${q(mnt)}`, { as, timeoutMs: 20_000 });
  if (d.code !== 0) d = await sh(`/sbin/umount -f ${q(mnt)}`, { as, timeoutMs: 20_000 });
  await sh(`kill -9 ${s.a.pid}`, { as: "root" });
  return d;
}

async function macos(): Promise<void> {
  await step("mac.env", async () => {
    fact("mac.os", (await sh("sw_vers; uname -a")).out.trim());
    fact("mac.actor", (await sh(`id ${ACTOR}; dseditgroup -o checkmember -m ${ACTOR} admin; sudo -l -U ${ACTOR} 2>&1 | tail -2; ls -ld ${q(HOMEA)}`)).out.trim());
    fact("mac.sysctl", (await sh("sysctl vfs.generic.nfs.client 2>/dev/null | head -30; sysctl -a 2>/dev/null | grep -i usermount")).out.trim().slice(0, 1500));
    await sh(`mkdir -p ${q(HOMES)}`, { as: "actor" });
  });

  await step("mac.nfs.rule1", async () => {
    // mount_nfs's default reserved source port needs root: the plain user mount fails without noresvport.
    const resv = await nfsUp("soft,intr,nobrowse", MNT);
    fact("mac.nfs.rule1.withoutNoresvport", brief(resv.mount));
    if (resv.mount.code === 0) await nfsDown(resv);
    else await sh(`kill -9 ${resv.a.pid}`, { as: "root" });
    const s = await nfsUp(NFS_SAFE);
    fact("mac.nfs.rule1.asStandardUser", { options: NFS_SAFE, mount: brief(s.mount) });
    fact("mac.nfs.mountLine", (await sh(`/sbin/mount | grep -F ${q(MNT)}`, { as: "actor" })).out.trim());
    // A second MOUNT with the same one-time path, by another user: the export lets one in.
    const again = await sh(`mkdir -p /tmp/fsprobe-steal && /sbin/mount_nfs -o vers=3,tcp,port=${s.a.port},mountport=${s.a.port},soft,noresvport,nobrowse 127.0.0.1:${s.a.export} /tmp/fsprobe-steal`, { as: "runner", timeoutMs: 20_000 });
    fact("mac.nfs.secondMountByAnotherUser", brief(again));
    if (again.code === 0) await sh("/sbin/umount -f /tmp/fsprobe-steal", { timeoutMs: 15_000 });

    await step("mac.nfs.visibility", async () => {
      const looks: [string, As, string][] = [
        ["actorListsMount", "actor", `ls ${q(MNT)} | head -5`],
        ["runnerMountTable", "runner", `/sbin/mount | grep -c -F ${q(MNT)}`],
        ["runnerByPath", "runner", `ls ${q(MNT)} 2>&1 | head -3`],
        ["rootByPath", "root", `ls ${q(MNT)} 2>&1 | head -3`],
        ["volumesFolder", "runner", "ls /Volumes"],
        ["dfAsRunner", "runner", `df -h | grep -F ${q(MNT)} || echo not-listed`],
        ["diskutilInfo", "runner", `diskutil info ${q(MNT)} 2>&1 | head -12`],
        ["spotlight", "runner", `mdutil -s ${q(MNT)} 2>&1`],
        ["finderDisks", "runner", `osascript -e 'tell application "Finder" to get name of every disk' 2>&1`],
        ["anyLocalProcessReachesPort", "runner", `nc -z -G 2 127.0.0.1 ${s.a.port} && echo port-open`],
      ];
      for (const [name, as, cmd] of looks) fact(`mac.nfs.visibility.${name}`, brief(await sh(cmd, { as, timeoutMs: 20_000 })));
    });

    await step("mac.nfs.seatbelt", async () => {
      const sb = (profile: string, cmd: string) => `sandbox-exec -p ${q(profile)} ${cmd}`;
      const net = "(version 1)(allow default)(deny network*)";
      fact("mac.nfs.seatbelt.readUnderDenyNetwork", brief(await sh(sb(net, `/bin/cat ${q(MNT)}/stat.txt`), { as: "actor", timeoutMs: 20_000 })));
      fact("mac.nfs.seatbelt.writeUnderDenyNetwork", brief(await sh(sb(net, `/bin/sh -c 'echo sb > ${MNT}/sb.txt && cat ${FAR}/sb.txt'`), { as: "actor", timeoutMs: 20_000 })));
      fact("mac.nfs.seatbelt.connectExportPortUnderDenyNetwork", brief(await sh(sb(net, `/usr/bin/nc -z -G 2 127.0.0.1 ${s.a.port}`), { as: "actor", timeoutMs: 20_000 })));
      fact("mac.nfs.seatbelt.pathDenyRead", brief(await sh(sb(`(version 1)(allow default)(deny file-read* (subpath "${MNT}"))`, `/bin/cat ${q(MNT)}/stat.txt`), { as: "actor", timeoutMs: 20_000 })));
      fact("mac.nfs.seatbelt.pathDenyWrite", brief(await sh(sb(`(version 1)(allow default)(deny file-write* (subpath "${MNT}"))`, `/bin/sh -c 'echo x > ${MNT}/sbw.txt'`), { as: "actor", timeoutMs: 20_000 })));
      fact("mac.nfs.seatbelt.denyDefaultNoNetwork", brief(await sh(sb(`(version 1)(deny default)(allow process*)(allow file-read*)(allow sysctl-read)(allow mach-lookup)`, `/bin/cat ${q(MNT)}/stat.txt`), { as: "actor", timeoutMs: 20_000 })));
    });

    await step("mac.nfs.semantics", async () => {
      const r = await sh(`bash ${BIN}/semantics.sh ${q(MNT)} ${q(FAR)}`, { as: "actor", timeoutMs: 300_000 });
      fact("mac.nfs.semantics", r.out.split("\n").filter((l) => l.startsWith("[sem]")));
    });

    await step("mac.nfs.coherence", async () => {
      fact("mac.nfs.coherence.actimeo1", await coherence(MNT));
    });
    await nfsDown(s);
  });

  await step("mac.nfs.exec", async () => {
    const s = await nfsUp(NFS_SAFE.replace(",noexec,nosuid,nodev", ""));
    fact("mac.nfs.exec.withoutNoexec", brief(await sh(`printf '#!/bin/sh\\necho ran\\n' > ${q(MNT)}/x.sh && chmod +x ${q(MNT)}/x.sh && ${q(MNT)}/x.sh; rm -f ${q(MNT)}/x.sh`, { as: "actor", timeoutMs: 30_000 })));
    await nfsDown(s);
    const n = await nfsUp(NFS_SAFE.replace("actimeo=1", "noac"));
    fact("mac.nfs.coherence.noac", await coherence(MNT));
    await nfsDown(n);
  });

  await step("mac.nfs.refusals", async () => {
    // What a command is told when the far side refuses a write, and when the mount is read-only.
    const s = await nfsUp(NFS_SAFE);
    fact("mac.nfs.refusal.farSideRefuses", brief(await sh(`echo y > ${q(MNT)}/locked/new.txt`, { as: "actor", timeoutMs: 20_000 })));
    await nfsDown(s);
    const r = await nfsUp(`${NFS_SAFE},ro`);
    fact("mac.nfs.refusal.readOnlyMount", brief(await sh(`echo y > ${q(MNT)}/new.txt; cat ${q(MNT)}/stat.txt`, { as: "actor", timeoutMs: 20_000 })));
    await nfsDown(r);
  });

  await step("mac.nfs.tcc", async () => {
    // A fresh binary of the runner's (the logged-in GUI user) reading a network volume of its own: does
    // macOS's "network volumes" privacy consent stop it, and what does tccd log?
    const tmnt = "/Users/runner/fsprobe-tcc";
    const s = await nfsUp(NFS_SAFE, tmnt, 0, "runner");
    fact("mac.tcc.mount", brief(s.mount));
    fact("mac.tcc.freshBinaryRead", brief(await sh(`${BIN}/fsread ${tmnt}/stat.txt`, { timeoutMs: 20_000 })));
    const sa = await nfsUp(NFS_SAFE);
    fact("mac.tcc.freshBinaryReadAsActor", brief(await sh(`${BIN}/fsread ${q(MNT)}/stat.txt`, { as: "actor", timeoutMs: 20_000 })));
    await nfsDown(sa);
    fact("mac.tcc.log", brief(await sh(`log show --last 5m --style compact --predicate 'process == "tccd"' 2>/dev/null | grep -i -E "networkvolume|SystemPolicyNetwork|fsread" | tail -20`, { as: "root", timeoutMs: 60_000 }), 2500));
    fact("mac.tcc.systemDb", brief(await sh(`sqlite3 "/Library/Application Support/com.apple.TCC/TCC.db" "select service, client, auth_value from access where service like '%Volume%'" 2>&1 | head -20`, { as: "root", timeoutMs: 20_000 }), 1500));
    fact("mac.tcc.userDb", brief(await sh(`sqlite3 "$HOME/Library/Application Support/com.apple.TCC/TCC.db" "select service, client, auth_value from access where service like '%Volume%'" 2>&1 | head -20`, { timeoutMs: 20_000 }), 1500));
    await nfsDown(s, tmnt, "runner");
  });

  await step("mac.nfs.storage", async () => {
    const s = await nfsUp(NFS_SAFE);
    fact("mac.nfs.storage.mount", brief(s.mount));
    await storage("mac.nfs", MNT, { ctl: s.a.ctl, kind: "nfs" }, () => nfsDown(s));
  });

  if (want("webdav")) await step("mac.webdav", async () => {
    const DMNT = `${HOMES}/Dav`;
    const up = async () => {
      const { h, a } = await announced(`exec ${BIN}/davd -root ${q(FAR)}`, "actor");
      const m = await sh(`mkdir -p ${q(DMNT)} && /sbin/mount_webdav -S -o nobrowse,noexec,nosuid,nodev http://127.0.0.1:${a.port}/ ${q(DMNT)}`, { as: "actor", timeoutMs: 60_000 });
      return { h, a, m };
    };
    const down = async (s: { a: any }) => {
      let d = await sh(`/sbin/umount ${q(DMNT)}`, { as: "actor", timeoutMs: 20_000 });
      if (d.code !== 0) d = await sh(`/sbin/umount -f ${q(DMNT)}`, { as: "actor", timeoutMs: 20_000 });
      await sh(`kill -9 ${s.a.pid}`, { as: "root" });
      return d;
    };
    const s = await up();
    fact("mac.webdav.rule1.asStandardUser", brief(s.m));
    if (s.m.code !== 0) { await sh(`kill -9 ${s.a.pid}`, { as: "root" }); return; }
    fact("mac.webdav.mountLine", (await sh(`/sbin/mount | grep -F ${q(DMNT)}`)).out.trim());
    fact("mac.webdav.semantics", (await sh(`bash ${BIN}/semantics.sh ${q(DMNT)} ${q(FAR)}`, { as: "actor", timeoutMs: 300_000 })).out.split("\n").filter((l) => l.startsWith("[sem]")));
    await down(s);
    const s2 = await up();
    await storage("mac.webdav", DMNT, { ctl: s2.a.ctl, kind: "dav" }, () => down(s2));
    const s3 = await up();
    await freeze("mac.webdav.freeze", {
      pid: s3.a.pid, holdMs: 30_000, ticks: [2000, 10_000, 20_000, 29_000], afterHold: "kill",
      blocked: [{ as: "actor", name: "readNewFile", cmd: `cat ${q(DMNT)}/fresh5/r.bin | wc -c` }],
      observers: [
        { as: "actor", name: "newStat", cmd: `stat ${q(DMNT)}/stat.txt` },
        { as: "actor", name: "lsParent", cmd: `ls ${q(HOMES)}` },
        { as: "actor", name: "lsLongParent", cmd: `ls -l ${q(HOMES)}` },
        { as: "actor", name: "df", cmd: "df -k | wc -l" },
      ],
      recover: [{ as: "actor", name: "umount", cmd: `/sbin/umount ${q(DMNT)}` }, { as: "actor", name: "umountForce", cmd: `/sbin/umount -f ${q(DMNT)}; /sbin/mount | grep -c -F ${q(DMNT)}` }],
    });
  });

  if (want("cost")) await step("mac.nfs.cost", async () => {
    await costLocal();
    for (const [delay, to] of [[0, 120_000], [20, 180_000], [150, 180_000]] as const) {
      const s = await nfsUp(NFS_SAFE, MNT, delay);
      await cost("mac.nfs", MNT, s.a.ctl, delay, to);
      await nfsDown(s);
    }
  });

  await step("mac.nfs.freezeSafe", async () => {
    const s = await nfsUp(NFS_SAFE);
    await nfsFreeze("mac.nfs.freezeSafe", s, "resume", "fresh");
    const s2 = await nfsUp(NFS_SAFE);
    await nfsFreeze("mac.nfs.killSafe", s2, "kill", "fresh2");
  });
  await step("mac.nfs.kernelLog", async () => {
    fact("mac.nfs.kernelLog", brief(await sh(`log show --last 30m --style compact --predicate 'eventMessage CONTAINS[c] "nfs server" OR eventMessage CONTAINS[c] "not responding" OR eventMessage CONTAINS[c] "KUNC" OR process == "NetAuthAgent" OR process == "UserNotificationCenter"' 2>/dev/null | tail -40`, { as: "root", timeoutMs: 90_000 }), 4000));
  });
  // Last: macOS's own default (a hard mount), whose callers can outlive everything.
  if (want("hard")) await step("mac.nfs.freezeHard", async () => {
    const s = await nfsUp("intr,locallocks,nobrowse,noresvport");
    await nfsFreeze("mac.nfs.freezeHard", s, "kill", "fresh3");
  });
}

async function nfsFreeze(label: string, s: { a: any }, after: "resume" | "kill", fresh: string): Promise<void> {
  await freeze(label, {
    pid: s.a.pid, holdMs: 30_000, ticks: [1000, 3000, 6000, 10_000, 16_000, 22_000, 29_000], afterHold: after,
    blocked: [
      { as: "actor", name: "readNewFile", cmd: `cat ${q(MNT)}/${fresh}/r.bin | wc -c` },
      { as: "actor", name: "statNewFile", cmd: `stat ${q(MNT)}/${fresh}/s.txt` },
      { as: "actor", name: "listNewFolder", cmd: `ls ${q(MNT)}/${fresh}/d` },
    ],
    observers: [
      { as: "actor", name: "newStat", cmd: `stat ${q(MNT)}/stat.txt` },
      { as: "actor", name: "lsParent", cmd: `ls ${q(HOMES)}` },
      { as: "actor", name: "lsLongParent", cmd: `ls -l ${q(HOMES)}` },
      { as: "actor", name: "dfAll", cmd: "df -k | wc -l" },
      { as: "actor", name: "mountTable", cmd: "/sbin/mount | wc -l" },
      { as: "runner", name: "dfOtherUser", cmd: "df -k | wc -l" },
      { as: "actor", name: "statfsMount", cmd: `df -k ${q(MNT)}` },
    ],
    recover: [
      { as: "actor", name: "umount", cmd: `/sbin/umount ${q(MNT)}` },
      { as: "actor", name: "umountForce", cmd: `/sbin/umount -f ${q(MNT)}` },
      { as: "actor", name: "diskutilForce", cmd: `diskutil unmount force ${q(MNT)}` },
      { as: "actor", name: "stillMounted", cmd: `/sbin/mount | grep -c -F ${q(MNT)}` },
    ],
  });
  await sh(`kill -9 ${s.a.pid}`, { as: "root" });
}

/** How long a change made on the far disk takes to show through the mount: a new size, new content, a new name. */
async function coherence(m: string): Promise<unknown> {
  const script = `
import os, time, json
m, far = ${JSON.stringify(m)}, ${JSON.stringify(FAR)}
out = {}
def wait(test, limit=10.0):
    t = time.time()
    while time.time() - t < limit:
        try:
            if test(): return round((time.time() - t) * 1000)
        except Exception: pass
        time.sleep(0.02)
    return "not within 10 s"
open(far + "/co.txt", "w").write("a" * 100); time.sleep(0.2)
os.stat(m + "/co.txt"); open(m + "/co.txt").read()
open(far + "/co.txt", "w").write("b" * 46)
out["newSize"] = wait(lambda: os.stat(m + "/co.txt").st_size == 46)
out["newContent"] = wait(lambda: open(m + "/co.txt").read() == "b" * 46)
os.listdir(m)
open(far + "/co-new.txt", "w").write("n")
out["newName"] = wait(lambda: "co-new.txt" in os.listdir(m))
os.remove(far + "/co-new.txt")
out["removedName"] = wait(lambda: "co-new.txt" not in os.listdir(m))
print(json.dumps(out))
`;
  const r = await sh(`python3 -c ${q(script)}`, { as: "actor", timeoutMs: 120_000 });
  try { return JSON.parse(r.out.trim().split("\n").pop()!); } catch { return brief(r); }
}

// ---------------------------------------------------------------------------------------------
// Linux

const BWRAP_ARGS = (bind: string) =>
  `bwrap --die-with-parent --new-session --unshare-pid --unshare-ipc --unshare-uts --unshare-cgroup-try --unshare-user --disable-userns --unshare-net --cap-drop ALL --ro-bind / / --dev /dev --proc /proc --bind ${q(bind)} ${q(bind)} --`;

async function linux(): Promise<void> {
  await step("linux.env", async () => {
    fact("linux.os", (await sh("uname -a; . /etc/os-release; echo $PRETTY_NAME")).out.trim());
    fact("linux.actor", (await sh(`id ${ACTOR}; sudo -l -U ${ACTOR} 2>&1 | tail -2; ls -ld ${q(HOMEA)}`)).out.trim());
    fact("linux.sysctl", (await sh("for k in kernel.apparmor_restrict_unprivileged_userns kernel.unprivileged_userns_clone user.max_user_namespaces fs.mount-max; do printf '%s=' $k; sysctl -n $k 2>&1; done")).out.trim());
    fact("linux.fuse", (await sh(`ls -l /dev/fuse; command -v fusermount3 fusermount; ls -l $(command -v fusermount3) 2>/dev/null; for f in /proc/sys/fs/fuse/*; do echo "$f=$(cat $f)"; done; ls /sys/fs/fuse/connections 2>&1 | head; bwrap --version; aa-status 2>/dev/null | grep -i -E "bwrap|unshare|userns" | head`)).out.trim());
    fact("linux.fuse3PreinstalledOnImage", process.env.FSP_FUSE3_BEFORE ?? "unknown");
    await sh(`mkdir -p ${q(HOMES)}`, { as: "actor" });
  });

  // A: inside a user + mount namespace of the actor's own, by mount(2), no fusermount3.
  await step("linux.userns", async () => {
    await sh(`mkdir -p ${q(MNT)}`, { as: "actor" });
    // Under Ubuntu's AppArmor user-namespace restriction: what an unconfined process of the user gets, what the
    // distribution's bwrap gets, and whether bwrap's namespace can hold a FUSE mount.
    fact("linux.userns.unshareAsUser", brief(await sh("unshare -Urm -- id -u", { as: "actor", timeoutMs: 10_000 })));
    fact("linux.userns.bwrapUserns", brief(await sh("bwrap --unshare-user --ro-bind / / --dev /dev --proc /proc -- id -u", { as: "actor", timeoutMs: 10_000 })));
    fact("linux.userns.bwrapCapsInside", brief(await sh("bwrap --unshare-user --uid 0 --cap-add CAP_SYS_ADMIN --bind / / --dev-bind /dev /dev --proc /proc -- grep CapEff /proc/self/status", { as: "actor", timeoutMs: 10_000 })));
    fact("linux.userns.bwrapFuseMount", brief(await sh(`bwrap --unshare-user --uid 0 --cap-add CAP_SYS_ADMIN --bind / / --dev-bind /dev /dev --proc /proc -- timeout 5 ${BIN}/fused -direct -root ${q(FAR)} -mnt ${q(MNT)}`, { as: "actor", timeoutMs: 15_000 })));
    const start = () => announced(`exec unshare -Urm -- ${BIN}/fused -direct -root ${q(FAR)} -mnt ${q(MNT)} -o noexec,nosuid,nodev`, "actor").then(
      (x) => x, (e) => ({ error: String(e).slice(0, 600) }) as const);
    let s: any = await start();
    fact("linux.userns.rule1", "error" in s ? s.error : s.a.error ? s.a.error : "mounted");
    const restricted = (await sh("sysctl -n kernel.apparmor_restrict_unprivileged_userns 2>/dev/null")).out.trim() === "1";
    if (("error" in s || s.a.error) && restricted) {
      // The rest is a LABELLED run with the restriction lifted, to read the remaining facts.
      await sh("sysctl -w kernel.apparmor_restrict_unprivileged_userns=0", { as: "root" });
      fact("linux.userns.LABEL", "restriction lifted by sudo for the remaining userns facts");
      s = await start();
      fact("linux.userns.rule1WithoutRestriction", "error" in s ? s.error : s.a.error ? s.a.error : "mounted");
    }
    if ("error" in s || s.a.error) return;
    const pid = s.a.pid;
    const inside = (cmd: string) => `nsenter -t ${pid} -U -m --preserve-credentials -- /bin/bash -c ${q(cmd)}`;
    const looks: [string, As, string][] = [
      ["insideReads", "actor", inside(`cat ${MNT}/stat.txt; ls ${MNT} | head -3`)],
      ["insideMountLine", "actor", inside(`grep fuse.fsprobe /proc/self/mountinfo`)],
      ["outsideSameUserByPath", "actor", `ls -la ${q(MNT)}`],
      ["outsideSameUserMountinfo", "actor", "grep -c fuse.fsprobe /proc/self/mountinfo"],
      ["outsideSameUserProcMounts", "actor", "grep -c fuse.fsprobe /proc/mounts"],
      ["outsideSameUserServerMountinfo", "actor", `grep fuse.fsprobe /proc/${pid}/mountinfo`],
      ["outsideSameUserViaProcRoot", "actor", `ls /proc/${pid}/root${MNT} 2>&1 | head -3`],
      ["otherUserViaProcRoot", "runner", `ls /proc/${pid}/root${MNT} 2>&1 | head -3`],
      ["rootViaProcRoot", "root", `ls /proc/${pid}/root${MNT} 2>&1 | head -3`],
      ["outsideDf", "actor", "df -k 2>&1 | grep -c -F /home/fsprobe/"],
    ];
    for (const [name, as, cmd] of looks) fact(`linux.userns.visibility.${name}`, brief(await sh(cmd, { as, timeoutMs: 20_000 })));
    fact("linux.userns.bwrapCarriesMount", brief(await sh(inside(`${BWRAP_ARGS(SCRATCH)} /bin/sh -c 'cat ${MNT}/stat.txt && echo bw > ${MNT}/bw.txt && echo wrote'`) + ` ; cat ${q(FAR)}/bw.txt`, { as: "actor", timeoutMs: 30_000 }), 600));
    fact("linux.userns.bwrapWriteDiag", brief(await sh(inside(`id; ls -ln ${MNT} | head -3; touch ${MNT}/plain.txt && echo plain-ok; ${BWRAP_ARGS(SCRATCH)} /bin/sh -c 'id; touch ${MNT}/inbw.txt && echo bw-ok'; bwrap --die-with-parent --unshare-pid --unshare-net --cap-drop ALL --ro-bind / / --dev /dev --proc /proc --bind ${SCRATCH} ${SCRATCH} -- /bin/sh -c 'touch ${MNT}/nouserns.txt && echo nouserns-ok'`), { as: "actor", timeoutMs: 30_000 }), 900));
    fact("linux.userns.bwrapExecNoexec", brief(await sh(inside(`printf '#!/bin/sh\\necho ran\\n' > ${MNT}/x.sh; chmod +x ${MNT}/x.sh; ${BWRAP_ARGS(SCRATCH)} ${MNT}/x.sh`), { as: "actor", timeoutMs: 30_000 })));
    fact("linux.userns.walkerDescends", brief(await sh(inside(`echo all=$(find ${SCRATCH} | wc -l) xdev=$(find ${SCRATCH} -xdev | wc -l)`), { as: "actor", timeoutMs: 60_000 })));
    // Freeze the server: who hangs, inside and outside the namespace.
    await freeze("linux.userns.freeze", {
      pid, holdMs: 30_000, ticks: [1000, 6000, 16_000, 29_000], afterHold: "kill",
      blocked: [{ as: "actor", name: "insideRead", cmd: inside(`cat ${MNT}/fresh/r.bin | wc -c`) }, { as: "actor", name: "insideStat", cmd: inside(`stat ${MNT}/fresh/s.txt`) }],
      observers: [
        { as: "actor", name: "insideNewStat", cmd: inside(`stat ${MNT}/stat.txt`) },
        { as: "actor", name: "outsideDf", cmd: "df -k | wc -l" },
        { as: "actor", name: "outsideLsLongParent", cmd: `ls -l ${q(HOMES)}` },
        { as: "actor", name: "outsideStatMountPoint", cmd: `stat ${q(MNT)}` },
        { as: "actor", name: "outsideViaProcRoot", cmd: `ls /proc/${pid}/root${MNT}` },
      ],
      recover: [
        { as: "actor", name: "nsGoneAfterServerKilled", cmd: `ps -o pid,stat,comm --ppid ${pid} 2>&1; grep -l fuse.fsprobe /proc/[0-9]*/mountinfo 2>/dev/null | head -5; echo end` },
      ],
    });
  });

  // C: the host's fusermount3 (fuse3), in the actor's own mount namespace: every process of the user sees it.
  await step("linux.host", async () => {
    const up = async (delayMs = 0, opts = "noexec,nosuid,nodev", ttl = "1s") => {
      const { h, a } = await announced(`exec ${BIN}/fused -root ${q(FAR)} -mnt ${q(MNT2)} -delay ${delayMs}ms -ttl ${ttl} -o ${opts}`, "actor");
      return { h, a };
    };
    const down = async (s: { a: any }) => {
      const d = await sh(`fusermount3 -u ${q(MNT2)} || fusermount3 -u -z ${q(MNT2)}`, { as: "actor", timeoutMs: 20_000 });
      await sh(`kill -9 ${s.a.pid}`, { as: "root" });
      return d;
    };
    await sh(`mkdir -p ${q(MNT2)}`, { as: "actor" });
    let s;
    try { s = await up(); } catch (e) { fact("linux.host.rule1", String(e).slice(0, 600)); return; }
    fact("linux.host.rule1", s.a.error ?? "mounted through fusermount3 as the standard user");
    const looks: [string, As, string][] = [
      ["sameUserByPath", "actor", `ls ${q(MNT2)} | head -3`],
      ["otherUserByPath", "runner", `ls ${q(MNT2)} 2>&1 | head -3`],
      ["rootByPath", "root", `ls ${q(MNT2)} 2>&1 | head -3`],
      ["otherUserProcMounts", "runner", `grep fuse.fsprobe /proc/mounts`],
      ["bwrapSeesIt", "actor", `${BWRAP_ARGS(SCRATCH)} /bin/sh -c 'cat ${MNT2}/stat.txt && echo bw2 > ${MNT2}/bw2.txt && echo wrote'; cat ${q(FAR)}/bw2.txt`],
      ["walkerDescends", "actor", `echo all=$(find ${q(SCRATCH)} 2>/dev/null | wc -l) xdev=$(find ${q(SCRATCH)} -xdev | wc -l)`],
      ["fusectlAbortFile", "actor", "ls -l /sys/fs/fuse/connections/*/abort 2>&1 | head -3"],
    ];
    for (const [name, as, cmd] of looks) fact(`linux.host.visibility.${name}`, brief(await sh(cmd, { as, timeoutMs: 30_000 })));
    fact("linux.host.semantics", (await sh(`bash ${BIN}/semantics.sh ${q(MNT2)} ${q(FAR)}`, { as: "actor", timeoutMs: 300_000 })).out.split("\n").filter((l) => l.startsWith("[sem]")));
    fact("linux.host.coherence.ttl1s", await coherence(MNT2));
    await down(s);
    s = await up(0, "nosuid,nodev");
    fact("linux.host.exec.withoutNoexec", brief(await sh(`printf '#!/bin/sh\\necho ran\\n' > ${q(MNT2)}/x.sh && chmod +x ${q(MNT2)}/x.sh && ${q(MNT2)}/x.sh; rm -f ${q(MNT2)}/x.sh`, { as: "actor", timeoutMs: 30_000 })));
    await down(s);
    s = await up(0, "noexec,nosuid,nodev", "0s");
    fact("linux.host.coherence.ttl0", await coherence(MNT2));
    await down(s);
    s = await up();
    await storage("linux.fuse", MNT2, { ctl: s.a.ctl, kind: "fuse" }, () => down(s!));
    if (want("cost")) {
      await costLocal();
      for (const [delay, to] of [[0, 120_000], [20, 180_000], [150, 180_000]] as const) {
        const c = await up(delay);
        await cost("linux.fuse", MNT2, c.a.ctl, delay, to);
        await down(c);
      }
    }
    s = await up();
    await freeze("linux.host.freeze", {
      pid: s.a.pid, holdMs: 30_000, ticks: [1000, 3000, 6000, 16_000, 29_000], afterHold: "resume",
      blocked: [{ as: "actor", name: "readNewFile", cmd: `cat ${q(MNT2)}/fresh2/r.bin | wc -c` }, { as: "actor", name: "statNewFile", cmd: `stat ${q(MNT2)}/fresh2/s.txt` }],
      observers: [
        { as: "actor", name: "newStat", cmd: `stat ${q(MNT2)}/stat.txt` },
        { as: "actor", name: "lsParent", cmd: `ls ${q(HOMES)}` },
        { as: "actor", name: "lsLongParent", cmd: `ls -l ${q(HOMES)}` },
        { as: "actor", name: "dfAll", cmd: "df -k | wc -l" },
        { as: "runner", name: "dfOtherUser", cmd: "df -k | wc -l" },
        { as: "root", name: "dfRoot", cmd: "df -k | wc -l" },
        { as: "actor", name: "findHome", cmd: `find ${q(HOMEA)} -name nothing-here` },
      ],
      recover: [],
    });
    // Kill a blocked reader, and take the mount away while the server is frozen.
    const s2 = await up(30_000);
    const r = bg(`cat ${q(MNT2)}/fresh3/r.bin | wc -c`, "actor");
    await sleep(3000);
    await sh(`kill -STOP ${s2.a.pid}`, { as: "root" });
    const readers = (await sh(`pgrep -u ${ACTOR} -x cat`)).out.trim().split("\n").filter(Boolean);
    const t = performance.now();
    await sh(`kill -9 ${readers.join(" ")}`, { as: "root" });
    await sleep(1000);
    fact("linux.host.killBlockedReader", { readers, killedPids: readers, stillThere: (await sh(`ps -o pid,stat,wchan:30,comm -p ${readers.join(",") || 1}`)).out.trim(), ms: Math.round(performance.now() - t), pipeline: r.done ?? "running" });
    fact("linux.host.lazyUnmountWhileFrozen", brief(await sh(`fusermount3 -u -z ${q(MNT2)}; grep -c fuse.fsprobe /proc/self/mountinfo`, { as: "actor", timeoutMs: 20_000 })));
    fact("linux.host.dfAfterLazyUnmount", brief(await sh("df -k | wc -l", { as: "actor", timeoutMs: 5000 })));
    await sh(`kill -CONT ${s2.a.pid}; sleep 1; kill -9 ${s2.a.pid}`, { as: "root" });
    // Kill the server under a read in flight.
    const s3 = await up(2000);
    const rd = bg(`cat ${q(MNT2)}/fresh4/r.bin | wc -c`, "actor");
    await sleep(3000);
    await sh(`kill -9 ${s3.a.pid}`, { as: "root" });
    const d = await rd.wait(10_000);
    const rf = await up();
    fact("linux.host.refusal.farSideRefuses", brief(await sh(`echo y > ${q(MNT2)}/locked/new.txt`, { as: "actor", timeoutMs: 20_000 })));
    await down(rf);
    const ro = await up(0, "ro,noexec,nosuid,nodev");
    fact("linux.host.refusal.readOnlyMount", brief(await sh(`echo y > ${q(MNT2)}/new.txt; cat ${q(MNT2)}/stat.txt`, { as: "actor", timeoutMs: 20_000 })));
    await down(ro);
    // LABELLED: the kernel's FUSE request timeout (off by default, root's sysctl) under a frozen server.
    const had = (await sh("sysctl -n fs.fuse.default_request_timeout 2>&1")).out.trim();
    const set = await sh("sysctl -w fs.fuse.max_request_timeout=10 fs.fuse.default_request_timeout=10", { as: "root" });
    fact("linux.host.requestTimeout.LABEL", { before: had, set: brief(set) });
    if (set.code === 0) {
      const t = await up();
      await sh(`kill -STOP ${t.a.pid}`, { as: "root" });
      const rd5 = bg(`cat ${q(MNT2)}/fresh5/r.bin | wc -c`, "actor");
      const d5 = await rd5.wait(45_000);
      fact("linux.host.requestTimeout.blockedReader", d5 ?? "still blocked after 45 s");
      fact("linux.host.requestTimeout.newOp", brief(await sh(`stat ${q(MNT2)}/stat.txt`, { as: "actor", timeoutMs: 20_000 })));
      fact("linux.host.requestTimeout.mountState", brief(await sh(`grep -c fuse.fsprobe /proc/self/mountinfo`, { as: "actor" })));
      await sh(`kill -CONT ${t.a.pid}; kill -9 ${t.a.pid}`, { as: "root" });
      await sh(`fusermount3 -u -z ${q(MNT2)}`, { as: "actor", timeoutMs: 10_000 });
      await sh("sysctl -w fs.fuse.default_request_timeout=0 fs.fuse.max_request_timeout=0", { as: "root" });
    }
    fact("linux.host.killServer", { reader: d ?? "still blocked after 10 s", newOp: brief(await sh(`stat ${q(MNT2)}/stat.txt`, { as: "actor", timeoutMs: 5000 })), left: brief(await sh(`grep fuse.fsprobe /proc/self/mountinfo`, { as: "actor" })), cleanup: brief(await sh(`fusermount3 -u ${q(MNT2)} && echo unmounted`, { as: "actor", timeoutMs: 10_000 })) });
  });
}

const main = async () => {
  fact("label", process.env.FSP_LABEL ?? process.platform);
  await step("fixture", fixture);
  if (MAC) await macos();
  else await linux();
  fact("done", true);
};
await main();
process.exit(0);
