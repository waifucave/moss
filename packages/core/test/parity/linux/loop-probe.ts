// Lead L13's loop rows (parity.yml, "parity · linux (loop …)"): what the engine's main thread is doing, read from /proc while it runs, and
// the hellos a client says to it while it starts. Facts only: thread states, system calls, the files a waiting call has open, the engine's
// children with their command lines. Never an environment, a token or a secret.
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readlinkSync, readSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { MossClient, RpcError } from "../../../../../scripts/acceptance/client";
import { parseStat } from "../../../../../scripts/acceptance/proc-state";
import { MOSS_PROTOCOL_VERSION } from "../../../../protocol/src/index";

/** x86_64 system call numbers this reads by name (the runner's machine); any other is printed by number. */
const SYSCALLS: Record<number, string> = {
  0: "read", 1: "write", 2: "open", 3: "close", 4: "stat", 7: "poll", 9: "mmap", 16: "ioctl", 17: "pread64", 18: "pwrite64", 19: "readv", 20: "writev",
  23: "select", 35: "nanosleep", 42: "connect", 72: "fcntl", 73: "flock", 74: "fsync", 75: "fdatasync", 76: "truncate", 82: "rename", 83: "mkdir",
  87: "unlink", 162: "sync", 277: "sync_file_range", 306: "syncfs", 316: "renameat2",
  45: "recvfrom", 47: "recvmsg", 56: "clone", 57: "fork", 58: "vfork", 59: "execve", 61: "wait4", 202: "futex", 230: "clock_nanosleep",
  232: "epoll_wait", 247: "waitid", 257: "openat", 262: "newfstatat", 270: "pselect6", 271: "ppoll", 281: "epoll_pwait", 332: "statx",
  435: "clone3", 441: "epoll_pwait2",
};
/** The event loop's own wait: the main thread is idle there, not held. */
const LOOP_WAITS = new Set([232, 281, 441]);
/** Calls whose first argument is a file descriptor. */
const FD_CALLS = new Set([0, 1, 3, 16, 17, 18, 19, 20, 45, 47, 72, 73, 74, 75, 277, 306]);
/** Calls whose first argument is an array of `struct pollfd` (8 bytes each) and second its length. */
const POLL_CALLS = new Set([7, 271]);

const read = (p: string): string => { try { return readFileSync(p, "utf8"); } catch { return ""; } };
const link = (p: string): string => { try { return readlinkSync(p); } catch { return "?"; } };
const cut = (s: string, n = 220): string => (s.length > n ? `${s.slice(0, n)}…` : s);

interface Syscall { nr: number | null; args: string[]; raw: string }

function syscallOf(pid: number, tid: number): Syscall {
  const raw = read(`/proc/${pid}/task/${tid}/syscall`).trim();
  const parts = raw.split(/\s+/);
  const nr = /^-?\d+$/.test(parts[0] ?? "") ? Number(parts[0]) : null;
  return { nr, args: parts.slice(1, 7), raw };
}

const callName = (s: Syscall): string => (s.nr === null ? (s.raw || "unreadable") : s.nr < 0 ? "none (blocked outside a call)" : `${SYSCALLS[s.nr] ?? "nr"}(${s.nr})`);

/** State letter, user+system CPU seconds and name of a thread (`/proc/<pid>/task/<tid>/stat`, read as the acceptance run reads it). */
export function threadStat(pid: number, tid: number): { state: string; cpu: number; comm: string } {
  const raw = read(`/proc/${pid}/task/${tid}/stat`);
  const st = parseStat(raw, 100);
  return { state: st?.state ?? "?", cpu: st?.cpu ?? 0, comm: raw.slice(raw.indexOf("(") + 1, raw.lastIndexOf(")")) };
}

/** The unix socket with this inode, as `ss` lists it (its path and its peer's inode), or nothing. */
function unixSocket(inode: string): string {
  const r = Bun.spawnSync(["ss", "-xpn"], { stdout: "pipe", stderr: "ignore" });
  const line = r.stdout.toString().split("\n").find((l) => l.split(/\s+/).includes(inode));
  return line === undefined ? "" : `; ss: ${cut(line.replace(/\s+/g, " ").trim(), 260)}`;
}

function fdFacts(pid: number, fd: number): string {
  const target = link(`/proc/${pid}/fd/${fd}`);
  const inode = /^socket:\[(\d+)\]$/.exec(target)?.[1];
  return `fd ${fd} -> ${target}${inode === undefined ? "" : unixSocket(inode)}`;
}

/** The fds a poll waits on, read from the engine's memory (a child of this process may be read so). */
function pollFds(pid: number, s: Syscall): number[] {
  const at = Number.parseInt(s.args[0] ?? "", 16);
  const n = Math.min(Number.parseInt(s.args[1] ?? "", 16), 16);
  if (!Number.isFinite(at) || !Number.isFinite(n) || n <= 0) return [];
  let fd: number | undefined;
  try {
    fd = openSync(`/proc/${pid}/mem`, "r");
    const buf = Buffer.alloc(8 * n);
    readSync(fd, buf, 0, buf.length, at);
    return Array.from({ length: n }, (_, i) => buf.readInt32LE(i * 8));
  } catch {
    return [];
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** A few plain lines on what the engine is doing now: its main thread, every other thread in one line, and its children. */
export function engineFacts(pid: number, since?: { cpu: number; at: number }): string[] {
  const out: string[] = [];
  if (!existsSync(`/proc/${pid}`)) return [`the engine (pid ${pid}) is gone`];
  const main = threadStat(pid, pid);
  const s = syscallOf(pid, pid);
  const cpu = since === undefined ? "" : `; ${(main.cpu - since.cpu).toFixed(2)} s of CPU on it in the last ${((Date.now() - since.at) / 1000).toFixed(1)} s`;
  // What kind of hold it is, said first: work in the engine's own JavaScript (the thread runs, its CPU time grows with the clock) or a wait.
  const busy = main.state === "R";
  out.push(busy ? "it is CPU work on the JS thread (the main thread runs), not a wait" : "it is a wait on the JS thread (the main thread sleeps in a call), not CPU work");
  out.push(`main thread ${pid} (${main.comm}): state ${main.state}${cpu}; wchan ${read(`/proc/${pid}/task/${pid}/wchan`) || "?"}; in ${callName(s)} args ${s.args.slice(0, 4).join(" ")}`);
  if (s.nr !== null && FD_CALLS.has(s.nr)) out.push(`  it waits on ${fdFacts(pid, Number.parseInt(s.args[0] ?? "-1", 16))}`);
  if (s.nr !== null && POLL_CALLS.has(s.nr)) {
    const fds = pollFds(pid, s);
    out.push(`  it polls ${fds.length === 0 ? "(the fds weren't readable)" : fds.map((fd) => fdFacts(pid, fd)).join(" | ")}`);
  }
  if (s.nr === 61 || s.nr === 247) out.push(`  it waits for child ${Number.parseInt(s.args[0] ?? "0", 16)}`);
  const others: string[] = [];
  let tids: string[] = [];
  try { tids = readdirSync(`/proc/${pid}/task`); } catch { /* gone */ }
  for (const t of tids) {
    const tid = Number(t);
    if (tid === pid) continue;
    const st = threadStat(pid, tid);
    const sc = syscallOf(pid, tid);
    let extra = "";
    if (sc.nr !== null && FD_CALLS.has(sc.nr)) extra = ` [${fdFacts(pid, Number.parseInt(sc.args[0] ?? "-1", 16))}]`;
    if (sc.nr !== null && POLL_CALLS.has(sc.nr)) extra = ` [polls ${pollFds(pid, sc).map((fd) => fdFacts(pid, fd)).join(" | ")}]`;
    others.push(`${tid} ${st.comm} ${st.state} ${callName(sc)}${extra}`);
  }
  out.push(`other threads (${others.length}): ${cut(others.join("; "), 1800)}`);
  const ps = Bun.spawnSync(["ps", "-o", "pid,etimes,args", "--ppid", String(pid)], { stdout: "pipe", stderr: "ignore" });
  const kids = ps.stdout.toString().trim().split("\n").slice(1).map((l) => cut(l.trim(), 200));
  out.push(`children: ${kids.length === 0 ? "none" : kids.join(" | ")}`);
  return out;
}

/** A wait of the main thread outside the event loop's own, seen for 2 s or more. */
export interface Hold { from: number; ms: number; call: string; facts: string[] }

/** Samples the engine's main thread every 250 ms from its start: a call other than the event loop's wait, the same one for 2 s or more,
 *  is a hold of the loop, and its facts are taken while it lasts (once per hold). */
export function watchMainThread(pid: number, say: (line: string) => void): { holds: Hold[]; stop: () => void } {
  const holds: Hold[] = [];
  let cur: { key: string; from: number; cpu: number; hold?: Hold } | undefined;
  const timer = setInterval(() => {
    if (!existsSync(`/proc/${pid}`)) return;
    const st = threadStat(pid, pid);
    const s = syscallOf(pid, pid);
    const waiting = (st.state === "S" || st.state === "D") && s.nr !== null && s.nr >= 0 && !LOOP_WAITS.has(s.nr);
    const key = waiting ? `${s.nr} ${s.args[0] ?? ""}` : "";
    const now = Date.now();
    if (cur !== undefined && cur.key !== key) {
      if (cur.hold !== undefined) { cur.hold.ms = now - cur.from; say(`the main thread's ${cur.hold.call} ended after ${(cur.hold.ms / 1000).toFixed(1)} s`); }
      cur = undefined;
    }
    if (!waiting) return;
    cur ??= { key, from: now, cpu: st.cpu };
    if (cur.hold === undefined && now - cur.from >= 2_000) {
      const facts = engineFacts(pid, { cpu: cur.cpu, at: cur.from });
      cur.hold = { from: cur.from, ms: now - cur.from, call: callName(s), facts };
      holds.push(cur.hold);
      say(`the main thread has been in ${callName(s)} for ${((now - cur.from) / 1000).toFixed(1)} s:`);
      for (const f of facts) say(`  ${f}`);
    }
  }, 250);
  return { holds, stop: () => clearInterval(timer) };
}

/** One hello: when it was sent, how long its answer took (null: none came), what it was, the main thread's CPU seconds while it waited, and
 *  the main thread's state read each second from 2 s on while it had no answer ("R" runs or waits for a CPU: work in the engine's own
 *  JavaScript; "S" or "D" sleeps in a call: a wait). */
export interface HelloTry { at: number; ms: number | null; answer: string; cpu: number | null; states: string[] }

/** What a slow hello's time went to: CPU work on the JS thread when the main thread ran (state R) every time it was read, or when its CPU
 *  time during the hello was 20 % of the hello's or more (a computing thread measured 27 to 80 %, a held one about 1 %); else a wait. */
export function slowHelloKind(t: HelloTry): { computing: boolean; why: string } {
  if (t.states.length > 0 && t.states.every((st) => st === "R")) return { computing: true, why: "computing (state R at every read)" };
  const share = t.ms !== null && t.ms > 0 && t.cpu !== null ? (t.cpu * 1000) / t.ms : 0;
  if (share >= 0.2) return { computing: true, why: `computing (${Math.round(share * 100)} % CPU)` };
  return { computing: false, why: "a wait" };
}

export const busyComputing = (t: HelloTry): boolean => slowHelloKind(t).computing;

/** How the hello poll reads the engine: whether it lives, its main thread's state letter and CPU seconds, and the facts printed for a late hello
 *  (a promise when taking them takes a while, as macOS's `sample` does). Linux's own reads /proc; the macOS rows give theirs (../macos). */
export interface EngineReader {
  alive: (pid: number) => boolean;
  thread: (pid: number) => { state: string; cpu: number };
  facts: (pid: number, since: { cpu: number; at: number }) => string[] | Promise<string[]>;
}
export const LINUX_READER: EngineReader = { alive: (pid) => existsSync(`/proc/${pid}`), thread: (pid) => threadStat(pid, pid), facts: engineFacts };

/** From now until `stop`, every 500 ms a NEW connection says hello to the engine and is closed once answered; a hello with no answer
 *  after 2 s has the engine's facts taken, once per stretch of late hellos. */
export function pollHellos(o: { socket: string; token: () => string; pid: number; say: (line: string) => void; reader?: EngineReader }): { tries: HelloTry[]; late: string[][]; stop: () => Promise<void> } {
  const tries: HelloTry[] = [];
  const late: string[][] = [];
  const open = new Set<Promise<void>>();
  // A stretch of late hellos: its first late hello has the facts taken, and again once 20 s into it (the same call or another).
  let stretch: { from: number; cpu: number; again: boolean } | undefined;
  let stopped = false;
  const rd = o.reader ?? LINUX_READER;
  const printed = (what: string, facts: string[]): void => {
    late.push(facts);
    o.say(what);
    for (const f of facts) o.say(`  ${f}`);
  };
  const take = (what: string, since: { cpu: number; at: number }): void => {
    const facts = rd.facts(o.pid, since);
    if (Array.isArray(facts)) printed(what, facts);
    else { const p = facts.then((f) => printed(what, f)); open.add(p); void p.finally(() => open.delete(p)); }
  };
  const one = async (): Promise<void> => {
    const t: HelloTry = { at: Date.now(), ms: null, answer: "none", cpu: null, states: [] };
    const cpu = rd.thread(o.pid).cpu;
    tries.push(t);
    // The main thread's state each second from 2 s on, while this hello has no answer.
    let reads: ReturnType<typeof setInterval> | undefined;
    const watch = setTimeout(() => {
      if (t.ms !== null) return;
      t.states.push(rd.thread(o.pid).state);
      reads = setInterval(() => { if (t.ms === null) t.states.push(rd.thread(o.pid).state); }, 1_000);
      if (stretch === undefined) {
        stretch = { from: t.at, cpu, again: false };
        take(`a hello sent ${new Date(t.at).toISOString()} has no answer after 2 s:`, { cpu: stretch.cpu, at: t.at });
      } else if (!stretch.again && Date.now() - stretch.from >= 20_000) {
        stretch.again = true;
        take(`hellos have had no answer for ${((Date.now() - stretch.from) / 1000).toFixed(1)} s:`, { cpu: stretch.cpu, at: stretch.from });
      }
    }, 2_000);
    let client: MossClient | undefined;
    try {
      client = await MossClient.connect(o.socket, 180_000);
      const r = await client.request("protocol.hello", { protocolVersion: MOSS_PROTOCOL_VERSION, role: "app", token: o.token(), clientName: "parity-hello-probe", features: [] }, 180_000);
      t.answer = typeof r === "object" && r !== null && "device" in r ? "hello" : "answered";
    } catch (e) {
      // The engine's own refusal is an answer; a connection that closed, failed or timed out is none.
      const theirs = e instanceof RpcError && e.code !== -1 && e.code !== -2;
      t.answer = `${theirs ? "refused" : "no answer"}: ${cut(String((e as Error).message ?? e), 120)}`;
    } finally {
      t.ms = Date.now() - t.at;
      t.cpu = rd.alive(o.pid) ? rd.thread(o.pid).cpu - cpu : null;
      clearTimeout(watch);
      if (reads !== undefined) clearInterval(reads);
      client?.close();
      if (t.ms < 2_000) stretch = undefined;
    }
  };
  const timer = setInterval(() => {
    if (stopped) return;
    const p = one();
    open.add(p);
    void p.finally(() => open.delete(p));
  }, 500);
  return {
    tries, late,
    stop: async () => {
      stopped = true;
      clearInterval(timer);
      await Promise.race([Promise.all([...open]), Bun.sleep(200_000)]);
    },
  };
}

/** The app's own first connection, in its order (apps/desktop/src/main/index.ts, `makePair`'s prove and hello, `onConnected`, then
 *  `loadRegistry`, asked again on the app's growing wait while a read fails): each call and how it went, one line each. */
export async function appFirstConnection(o: { socket: string; token: string; say: (line: string) => void }): Promise<MossClient> {
  const client = await MossClient.connect(o.socket, 30_000);
  const call = async (method: string, params: unknown, ms = 10_000): Promise<unknown> => {
    const t0 = Date.now();
    try {
      const r = await client.request(method, params, ms);
      o.say(`app: ${method} answered in ${Date.now() - t0} ms`);
      return r;
    } catch (e) {
      o.say(`app: ${method} after ${Date.now() - t0} ms: ${cut(String((e as Error).message ?? e), 160)}`);
      throw e;
    }
  };
  await call("protocol.prove", { nonce: randomBytes(24).toString("base64url") }).catch(() => undefined);
  const hello = await call("protocol.hello", {
    protocolVersion: MOSS_PROTOCOL_VERSION, role: "app", token: o.token, clientName: "MOSS Code parity",
    features: ["app.show", "app.quit", "layers", "app.capture", "app.open", "app.render", "browser"],
  }) as { device?: string };
  // The answer key, as the app registers it on each connection (a key of this run, signed over the device the hello named).
  const { generateKeyPairSync, sign } = await import("node:crypto");
  const pair = generateKeyPairSync("ed25519");
  const publicKey = (pair.publicKey.export({ format: "der", type: "spki" }) as Buffer).subarray(-32).toString("base64");
  const statement = Buffer.from(`clover/answer-key/1\n${hello.device ?? ""}\n${publicKey}\nnone`);
  void call("device.answerKey.set", { publicKey, held: "none", signature: sign(null, statement, pair.privateKey).toString("base64") }).catch(() => undefined);
  void call("bot.list", {}, 4_000).catch(() => undefined);
  const areas = ["plugins", "app", "approvals", "surfaces", "release"];
  void call("events.subscribe", { areas }).then(() => call("card.list", {})).catch(() => undefined);
  const loadRegistry = async (): Promise<boolean> => {
    await call("events.subscribe", { areas }).catch(() => undefined);
    void call("presence.report", { windows: [] }, 5_000).then(() => call("card.placement", {})).catch(() => undefined);
    const [ui] = await Promise.all([
      call("plugin.ui", {}).catch(() => undefined),
      call("ui.settings", {}).catch(() => undefined),
      call("pair.status", {}).catch(() => undefined),
    ]);
    void Promise.all([call("command.list", {}), call("plugin.list", {})]).catch(() => undefined);
    await call("plugin.list", {}).catch(() => undefined);
    return ui !== undefined;
  };
  void (async () => {
    for (const wait of [0, 1_000, 2_000, 4_000, 8_000, 15_000]) {
      if (client.isClosed) return;
      await Bun.sleep(wait);
      if (await loadRegistry()) return;
    }
  })();
  return client;
}

/** The engine's loop lines of a block of 1 s or more in which the engine itself computed 1 s or more (its process CPU in the
 *  block): the loop held by its own work, not a block that is mostly the runner's other load keeping it from a CPU. */
export function heldByItsOwnWork(loopLines: readonly string[]): string[] {
  return loopLines.filter((l) => {
    const m = /the event loop was blocked ([\d.]+) s from [^;]*; this process used ([\d.]+) s of CPU/.exec(l);
    return m !== null && Number(m[1]) >= 1 && Number(m[2]) >= 1;
  });
}

/** What of a block line's time its named steps (the loop watch's `blocking`) don't account for, in seconds, as the watch
 *  says it ("unnamed in it: <s> s", their time merged, a step inside another counted once); undefined for a line that is
 *  not a block line. */
export function unnamedPartOf(line: string): number | undefined {
  const m = /the event loop was blocked ([\d.]+) s from /.exec(line);
  if (m === null) return undefined;
  // The watch's own figure: the block less its named steps' merged time (a step inside another counts once).
  const said = /; unnamed in it: ([\d.]+) s/.exec(line);
  if (said !== null) return Number(said[1]);
  // A line with no such figure: the whole block (named steps listed without it are not added up here).
  return Number(m[1]);
}
