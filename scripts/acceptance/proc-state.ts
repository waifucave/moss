// What an engine the run started was doing when it did not answer: its main thread's state and CPU time read twice, 1 s apart,
// and on Linux the kernel call it waits in. "state R, 0.97 s CPU in 1.0 s" is synchronous work in the engine itself; "state S,
// 0.00 s CPU in 1.0 s, waits in do_wait" (or futex_wait, poll) is the engine blocked in a synchronous child process or call; a
// process that is not running at all reads "state T" (stopped) or is gone. The run's own "app.ping silences: 0" can't tell a
// held engine from a healthy one, because the engine sends those pings.
//
// Reads only: Linux's /proc/<pid>/task/<pid>/stat (the main thread, where the event loop runs), /proc/<pid>/stat (the whole
// process) and /proc/<pid>/task/<pid>/wchan; macOS `ps -o state=,time=` (the process). Never the process's arguments or
// environment. Not read on Windows.
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

export interface ProcSample {
  state: string;
  /** CPU seconds (user + system) so far: the main thread's on Linux, the process's on macOS. */
  cpu: number;
  /** Linux: the whole process's CPU seconds (every thread). */
  processCpu?: number;
  /** Linux: the kernel call the main thread waits in ("0" when it waits in none). */
  wchan?: string;
}

/** /proc's stat line: the state and the CPU seconds (utime + stime). The command name is in parentheses and may hold spaces
 *  or parentheses itself, so the fields are counted after its last ')'. */
export function parseStat(text: string, ticksPerSecond: number): { state: string; cpu: number } | undefined {
  const close = text.lastIndexOf(")");
  if (close < 0) return undefined;
  const f = text.slice(close + 1).trim().split(/\s+/);
  // After the name: state (field 3 of proc(5)), then fields 4..; utime is field 14 and stime field 15.
  const state = f[0];
  const utime = Number(f[11]);
  const stime = Number(f[12]);
  if (state === undefined || !Number.isFinite(utime) || !Number.isFinite(stime) || ticksPerSecond <= 0) return undefined;
  return { state, cpu: (utime + stime) / ticksPerSecond };
}

/** `ps -o state=,time=`: "S      0:01.23" (macOS: [[dd-]hh:]mm:ss.ss), or "S 00:00:01" (procps). */
export function parsePs(text: string): { state: string; cpu: number } | undefined {
  const m = /^\s*(\S+)\s+(?:(\d+)-)?(\d+(?::\d+){1,2}(?:\.\d+)?)\s*$/.exec(text);
  if (m === null) return undefined;
  const parts = m[3]!.split(":").map(Number);
  let secs = 0;
  for (const p of parts) secs = secs * 60 + p;
  return { state: m[1]!, cpu: secs + Number(m[2] ?? 0) * 86_400 };
}

/** The one line for two samples `ms` apart. */
export function stateLine(a: ProcSample, b: ProcSample, ms: number): string {
  const used = Math.max(0, b.cpu - a.cpu).toFixed(2);
  const whole = a.processCpu !== undefined && b.processCpu !== undefined ? ` (the whole process ${Math.max(0, b.processCpu - a.processCpu).toFixed(2)} s)` : "";
  const waits = b.wchan === undefined ? "" : b.wchan === "0" || b.wchan === "" ? ", waits in no kernel call" : `, waits in ${b.wchan}`;
  return `state ${b.state}, ${used} s CPU in ${(ms / 1000).toFixed(1)} s${whole}${waits}`;
}

let ticks: number | undefined;
function ticksPerSecond(): number {
  if (ticks === undefined) {
    const r = spawnSync("getconf", ["CLK_TCK"], { encoding: "utf8", timeout: 2_000 });
    const n = Number((r.stdout ?? "").trim());
    ticks = Number.isFinite(n) && n > 0 ? n : 100;
  }
  return ticks;
}

/** One sample of `pid`, or why there is none. */
export function sampleOf(pid: number, platform: NodeJS.Platform = process.platform): ProcSample | string {
  try {
    if (platform === "linux") {
      const main = parseStat(readFileSync(`/proc/${pid}/task/${pid}/stat`, "utf8"), ticksPerSecond());
      const whole = parseStat(readFileSync(`/proc/${pid}/stat`, "utf8"), ticksPerSecond());
      if (main === undefined) return "its stat line could not be read";
      let wchan: string | undefined;
      try { wchan = readFileSync(`/proc/${pid}/task/${pid}/wchan`, "utf8").trim(); } catch { wchan = undefined; }
      return { ...main, ...(whole === undefined ? {} : { processCpu: whole.cpu }), ...(wchan === undefined ? {} : { wchan }) };
    }
    if (platform === "darwin") {
      const r = spawnSync("ps", ["-o", "state=,time=", "-p", String(pid)], { encoding: "utf8", timeout: 3_000 });
      const s = parsePs((r.stdout ?? "").trim());
      return s ?? "ps gave no line (the process is gone)";
    }
    return "not read on this system";
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT" ? "the process is gone" : `could not be read (${String(err).slice(0, 80)})`;
  }
}

/** The engine's state over 1 s, as one line; never throws. Windows: undefined (not read there). */
export async function procState(pid: number, o: { ms?: number; sample?: (pid: number) => ProcSample | string; sleep?: (ms: number) => Promise<void>; platform?: NodeJS.Platform } = {}): Promise<string | undefined> {
  const platform = o.platform ?? process.platform;
  if (platform === "win32") return undefined;
  const ms = o.ms ?? 1_000;
  const sample = o.sample ?? ((p: number) => sampleOf(p, platform));
  const sleep = o.sleep ?? ((t: number) => new Promise<void>((r) => setTimeout(r, t)));
  const a = sample(pid);
  if (typeof a === "string") return a;
  await sleep(ms);
  const b = sample(pid);
  if (typeof b === "string") return `state ${a.state}, then ${b}`;
  return stateLine(a, b, ms);
}
