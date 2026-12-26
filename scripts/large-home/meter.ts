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
interface Sample { group: Group; cpu: number; rss: number; wake: number; role: string }

/** The engine itself and each app including its helpers. CPU from cumulative times, RSS in KiB
 *  (shared pages counted in each process). Count only processes present at both ends for deltas. */
export function sample(roots: Partial<Roots>) {
  const read = wakeupCounter(), rows = new Map<number, Sample>();
  const at = performance.now();
  const all = execFileSync("ps", ["-axo", "pid=,ppid=,time=,rss=,comm="], { encoding: "utf8" });
  const children = new Map<number, number[]>();
  const stats = new Map<number, { cpu: number; rss: number; role: string }>();
  for (const line of all.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(?:(\d+):)?(\d+):([\d.]+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const pid = Number(m[1]), parent = Number(m[2]);
    const list = children.get(parent) ?? [];
    list.push(pid);
    children.set(parent, list);
    const role = /\((GPU|Renderer|Plugin)\)/.exec(m[7]!)?.[1] ?? "helper";
    stats.set(pid, { cpu: Number(m[3] ?? 0) * 3600 + Number(m[4]) * 60 + Number(m[5]), rss: Number(m[6]), role });
  }
  function take(group: Group, pid: number) {
    const s = stats.get(pid);
    if (s === undefined) throw new Error(`unreadable ${group} process`);
    let wake: number;
    try { wake = read(pid).interrupt; } catch (e) { if (pid === roots[group]) throw e; return; }
    rows.set(pid, { group, ...s, wake, role: pid === roots[group] ? "main" : s.role });
    if (group !== "engine") for (const child of children.get(pid) ?? []) take(group, child);
  }
  for (const group of ["engine", "code", "moss"] as const) {
    const pid = roots[group];
    if (pid !== undefined) take(group, pid);
  }
  // macOS may give several different Electron services the same "Helper" basename.
  // Read only children of our test windows, retaining just the Chromium process kind.
  const helpers = [...rows].filter(([, s]) => s.role === "helper").map(([pid]) => pid);
  if (helpers.length) {
    const kinds = execFileSync("ps", ["-ww", "-p", helpers.join(","), "-o", "pid=,command="], { encoding: "utf8" });
    for (const line of kinds.split("\n")) {
      const m = /^\s*(\d+)\s+.*?\s--type=([a-z-]+)\b/.exec(line);
      if (!m) continue;
      const s = rows.get(Number(m[1]));
      if (s) s.role = m[2] === "gpu-process" ? "GPU" : m[2] === "utility" && line.includes("network.mojom.NetworkService") ? "network" : m[2]!;
    }
  }
  return { at, rows };
}

export function cost(name: string, before: ReturnType<typeof sample>, after: ReturnType<typeof sample>) {
  const seconds = (after.at - before.at) / 1000;
  const round = (n: number) => Math.round(n * 10) / 10;
  for (const group of ["engine", "code", "moss"] as const) {
    let wake = 0, cpu = 0, rss = 0, gpu = 0;
    const byRole: Record<string, number> = {};
    for (const [pid, s] of after.rows) {
      if (s.group !== group) continue;
      rss += s.rss;
      const b = before.rows.get(pid);
      if (b?.group !== group) continue;
      wake += s.wake - b.wake;
      cpu += s.cpu - b.cpu;
      byRole[s.role] = round((byRole[s.role] ?? 0) + (s.wake - b.wake) / seconds);
      if (s.role === "GPU") gpu += s.cpu - b.cpu;
    }
    if (rss) report(group + "_" + name, { seconds: round(seconds), cpuPercent: round(100 * cpu / seconds), ...(byRole.GPU === undefined ? {} : { gpuProcessCpuPercent: round(100 * gpu / seconds) }), rssMiB: round(rss / 1024), wakesPerSec: round(wake / seconds), byRole });
  }
}
