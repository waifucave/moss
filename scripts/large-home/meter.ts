import { execFileSync } from "node:child_process";
import { wakeupCounter } from "../check-idle-wakeups";

export const report = (name: string, value: unknown) => console.log("[large-home]", name, JSON.stringify(value));
export const millis = (since: number) => Math.round(performance.now() - since);
export async function time<T>(name: string, action: () => Promise<T>): Promise<T> {
  const since = performance.now();
  const result = await action();
  report(name + "_ms", millis(since));
  return result;
}

export function disk(path: string): number {
  return Math.round(Number(execFileSync("du", ["-sk", path], { encoding: "utf8" }).split(/\s/)[0]) / 1024);
}

type Group = "engine" | "code" | "moss";
export type Roots = Record<Group, number>;
interface Sample { group: Group; cpu: number; rss: number; wake: number; gpu: boolean }

/** The engine itself and each app including its helpers. CPU from cumulative times, RSS in KiB
 *  (shared pages counted in each process). Count only processes present at both ends for deltas. */
export function sample(roots: Partial<Roots>) {
  const read = wakeupCounter(), rows = new Map<number, Sample>();
  const at = performance.now();
  const all = execFileSync("ps", ["-axo", "pid=,ppid=,time=,rss=,comm="], { encoding: "utf8" });
  const children = new Map<number, number[]>();
  const stats = new Map<number, { cpu: number; rss: number; gpu: boolean }>();
  for (const line of all.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(?:(\d+):)?(\d+):([\d.]+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const pid = Number(m[1]), parent = Number(m[2]);
    const list = children.get(parent) ?? [];
    list.push(pid);
    children.set(parent, list);
    stats.set(pid, { cpu: Number(m[3] ?? 0) * 3600 + Number(m[4]) * 60 + Number(m[5]), rss: Number(m[6]), gpu: m[7]!.includes("(GPU)") });
  }
  function take(group: Group, pid: number) {
    const s = stats.get(pid);
    if (s === undefined) throw new Error(`unreadable ${group} process`);
    let wake: number;
    try { wake = read(pid).interrupt; } catch (e) { if (pid === roots[group]) throw e; return; }
    rows.set(pid, { group, ...s, wake });
    if (group !== "engine") for (const child of children.get(pid) ?? []) take(group, child);
  }
  for (const group of ["engine", "code", "moss"] as const) {
    const pid = roots[group];
    if (pid !== undefined) take(group, pid);
  }
  return { at, rows };
}

export function cost(name: string, before: ReturnType<typeof sample>, after: ReturnType<typeof sample>) {
  const seconds = (after.at - before.at) / 1000;
  const round = (n: number) => Math.round(n * 10) / 10;
  for (const group of ["engine", "code", "moss"] as const) {
    let wake = 0, cpu = 0, rss = 0, gpu = 0;
    for (const [pid, s] of after.rows) {
      if (s.group !== group) continue;
      rss += s.rss;
      const b = before.rows.get(pid);
      if (b?.group !== group) continue;
      wake += s.wake - b.wake;
      cpu += s.cpu - b.cpu;
      if (s.gpu) gpu += s.cpu - b.cpu;
    }
    if (rss) report(group + "_" + name, { seconds: round(seconds), cpuPercent: round(100 * cpu / seconds), gpuProcessCpuPercent: round(100 * gpu / seconds), rssMiB: round(rss / 1024), wakesPerSec: round(wake / seconds) });
  }
}
