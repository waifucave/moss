// Lead L13's macOS loop rows (parity.yml, "parity · macos (loop)"): what the engine's main thread is doing, read with `ps -M` (a state letter
// and CPU time per thread) and, when a hello has had no answer for 2 s, one second of `sample` on the engine, whose heaviest main-thread stack
// names the call. Facts only: thread states, call names, the files the engine has open inside the row's own throwaway folder, the engine's
// children by name. Never an environment, a token or a secret.
import { readFileSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import { join } from "node:path";
import { slowHelloKind, type EngineReader, type HelloTry } from "../linux/loop-probe";

/** The macOS verdict on one hello. No answer is red. Over 2 s while the main thread waited (S or U, under 20 % CPU) is red, as on Linux; over 2 s
 *  while it computed (R, or 20 % CPU or more) is printed. Over 5 s: a waiting main thread is red; a runnable one is red when the 1-minute load was
 *  under 2 times the CPU count (a free machine should have run it), and only printed when the load was higher (it was starved of a CPU). */
export function macVerdict(t: HelloTry, load: number, ncpu: number): { red: boolean; printed: boolean; why: string } {
  if (t.ms === null || t.answer.startsWith("no answer")) return { red: true, printed: false, why: "no answer" };
  if (t.ms <= 2_000) return { red: false, printed: false, why: "" };
  const kind = slowHelloKind(t);
  // A hello whose main thread was never read has only its CPU share to go on, and a runnable thread starved under load shows a low one: it is
  // printed, never counted as a wait.
  if (!kind.computing && t.states.length === 0) return { red: false, printed: true, why: "over 2 s with no state read of the main thread (not counted as a wait)" };
  if (!kind.computing) return { red: true, printed: false, why: `a wait (${kind.why})` };
  if (t.ms <= 5_000) return { red: false, printed: true, why: `over 2 s while the engine was busy computing (${kind.why})` };
  const share = t.cpu !== null ? Math.round((t.cpu * 1000 * 100) / t.ms) : 0;
  const facts = `load ${load.toFixed(1)} on ${ncpu} CPUs, ${share} % of the main thread's CPU in the hello`;
  return load < 2 * ncpu
    ? { red: true, printed: false, why: `over 5 s and runnable with the load under 2 times the CPU count: ${facts}` }
    : { red: false, printed: true, why: `over 5 s, runnable but starved under load (not red): ${facts}` };
}


/** "m:ss.hh" (or "h:mm:ss") as `ps` writes a CPU time, in seconds. */
export function psSeconds(t: string): number {
  const parts = t.split(":").map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  return parts.length === 3 ? parts[0]! * 3600 + parts[1]! * 60 + parts[2]! : parts.length === 2 ? parts[0]! * 60 + parts[1]! : parts[0] ?? 0;
}

export interface MacThread { state: string; cpu: number; pcpu: number }

/** The threads of `ps -M -p <pid>`: the first row is the main thread. State is the first letter of STAT (R runs, S and I sleep, U waits uninterruptibly);
 *  cpu is its user plus system seconds. */
export function parsePsThreads(text: string): MacThread[] {
  const rows: MacThread[] = [];
  for (const line of text.split("\n")) {
    const m = /(\d+\.\d)\s+([A-Z][A-Za-z<>+]*)\s+\d+[A-Za-z]?\s+(\d+:\d+(?::\d+)?\.?\d*)\s+(\d+:\d+(?::\d+)?\.?\d*)/.exec(line);
    if (m === null) continue;
    rows.push({ state: m[2]![0]!, pcpu: Number(m[1]), cpu: psSeconds(m[3]!) + psSeconds(m[4]!) });
  }
  return rows;
}

export function macThreads(pid: number): MacThread[] {
  const r = Bun.spawnSync(["ps", "-M", "-p", String(pid)], { stdout: "pipe", stderr: "ignore" });
  return parsePsThreads(r.stdout.toString());
}

export const macThread = (pid: number): { state: string; cpu: number } => {
  const t = macThreads(pid)[0];
  return { state: t?.state ?? "?", cpu: t?.cpu ?? 0 };
};

export const macCpus = (): number => cpus().length;

export const macAlive = (pid: number): boolean => Bun.spawnSync(["ps", "-p", String(pid), "-o", "pid="], { stdout: "pipe", stderr: "ignore" }).stdout.toString().trim() !== "";

interface Node { depth: number; count: number; text: string }

const cleanFrame = (text: string): string => text.replace(/\s+\[0x[0-9a-f]+\]\s*$/i, "").replace(/\s+\+\s+\d+\s*$/, "").replace(/\s+/g, " ").trim();

/** The main thread's heaviest stack in `sample`'s call graph: the thread's own line, and the frames from its root to the leaf with their sample counts. */
export function heaviestMainStack(sample: string): { thread: string; total: number; frames: { count: number; text: string }[]; threads: number } | undefined {
  const at = sample.indexOf("Call graph:");
  if (at < 0) return undefined;
  const lines = sample.slice(at).split("\n").slice(1);
  const blocks: { head: string; total: number; nodes: Node[] }[] = [];
  for (const line of lines) {
    if (/^\s*Total number in stack|^Sort by top of stack|^Binary Images/.test(line)) break;
    const m = /^(\s*)((?:[+!:|]\s*)*)(\d+)\s+(.*)$/.exec(line);
    if (m === null) continue;
    const prefix = m[1]! + m[2]!;
    const text = m[4]!;
    if (m[2] === "" && /^Thread_/.test(text)) { blocks.push({ head: cleanFrame(text), total: Number(m[3]), nodes: [] }); continue; }
    blocks.at(-1)?.nodes.push({ depth: prefix.length, count: Number(m[3]), text: cleanFrame(text) });
  }
  const main = blocks.find((b) => /main-thread/.test(b.head)) ?? blocks[0];
  if (main === undefined) return undefined;
  const frames: { count: number; text: string }[] = [];
  let i = -1;
  let depth = -1;
  for (;;) {
    // The children of the node at i: the first deeper node after it and its siblings, until the depth falls back.
    let childDepth = -1;
    let best = -1;
    for (let j = i + 1; j < main.nodes.length; j++) {
      const n = main.nodes[j]!;
      if (n.depth <= depth) break;
      if (childDepth < 0) childDepth = n.depth;
      if (n.depth === childDepth && (best < 0 || n.count > main.nodes[best]!.count)) best = j;
    }
    if (best < 0) break;
    frames.push({ count: main.nodes[best]!.count, text: main.nodes[best]!.text });
    i = best;
    depth = main.nodes[best]!.depth;
  }
  return { thread: main.head, total: main.total, frames, threads: blocks.length };
}

/** The heaviest functions by time on top of a stack, whole process (sample's "Sort by top of stack" section), as `name (in image)` with their counts. */
export function topOfStack(sample: string, n = 8): string[] {
  const at = sample.indexOf("Sort by top of stack");
  if (at < 0) return [];
  const out: string[] = [];
  for (const line of sample.slice(at).split("\n").slice(1)) {
    const m = /^\s+(\S.*?)\s{2,}(\d+)\s*$/.exec(line);
    if (m === null) { if (out.length > 0) break; continue; }
    out.push(`${m[2]} ${cleanFrame(m[1]!)}`);
    if (out.length >= n) break;
  }
  return out;
}

/** `sample <pid> 1` of the engine, written to a file in the row's folder: plain `sample`, and `sudo -n sample` when plain is refused. */
async function takeSample(pid: number, file: string): Promise<{ text: string; how: string }> {
  const attempts: [string, string[]][] = [["sample", ["sample", String(pid), "1", "-file", file]], ["sudo -n sample", ["sudo", "-n", "sample", String(pid), "1", "-file", file]]];
  let why = "";
  for (const [how, argv] of attempts) {
    const p = Bun.spawn(argv, { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
    await p.exited;
    let text = "";
    try { text = readFileSync(file, "utf8"); } catch { text = out; }
    if (text.includes("Call graph:")) return { text, how };
    why += `${how}: exit ${p.exitCode}, ${(err || out).trim().replace(/\s+/g, " ").slice(0, 160)}; `;
  }
  return { text: "", how: why };
}

/** The files the engine has open inside `root` (the row's own throwaway folder), by fd: `lsof` rows of regular files and folders, names only. */
function openFilesIn(pid: number, root: string): string[] {
  const r = Bun.spawnSync(["lsof", "-n", "-P", "-p", String(pid)], { stdout: "pipe", stderr: "ignore" });
  const out: string[] = [];
  for (const line of r.stdout.toString().split("\n").slice(1)) {
    const f = line.trim().split(/\s+/);
    const at = line.indexOf(root);
    if (f.length < 9 || at < 0 || !["REG", "DIR"].includes(f[4] ?? "")) continue;
    out.push(`fd ${f[3]} ${f[4]} ${line.slice(at, at + 200)}`);
  }
  return out;
}

const cut = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…` : s);

/** The macOS reader for `pollHellos`: thread state and CPU from `ps -M`; the facts of a late hello from one second of `sample`. */
export function macReader(root: string): EngineReader & { loadBetween: (from: number, to: number) => number; tops: string[]; stop: () => void } {
  let n = 0;
  // The 1-minute load, read each second: a hello's load is the highest read while it waited.
  const loads: { at: number; load: number }[] = [{ at: Date.now(), load: loadavg()[0] ?? 0 }];
  const timer = setInterval(() => loads.push({ at: Date.now(), load: loadavg()[0] ?? 0 }), 1_000);
  const tops: string[] = [];
  return {
    tops,
    stop: () => clearInterval(timer),
    loadBetween: (from, to) => {
      const inside = loads.filter((l) => l.at >= from - 1_000 && l.at <= to + 1_000).map((l) => l.load);
      return inside.length > 0 ? Math.max(...inside) : (loads.at(-1)?.load ?? 0);
    },
    alive: macAlive,
    thread: macThread,
    facts: async (pid, since) => {
      const out: string[] = [];
      const threads = macThreads(pid);
      const main = threads[0];
      if (main === undefined) return [`the engine (pid ${pid}) is gone`];
      out.push(`main thread of ${pid}: state ${main.state}; ${(main.cpu - since.cpu).toFixed(2)} s of CPU on it in the last ${((Date.now() - since.at) / 1000).toFixed(1)} s (ps now: ${main.pcpu.toFixed(1)} %)`);
      out.push(main.state === "R" ? "it is CPU work on the JS thread (the main thread runs), not a wait" : "it is a wait on the JS thread (the main thread sleeps in a call), not CPU work");
      out.push(`other threads (${threads.length - 1}) by state: ${cut(Object.entries(threads.slice(1).reduce<Record<string, number>>((m, t) => ({ ...m, [t.state]: (m[t.state] ?? 0) + 1 }), {})).map(([k, v]) => `${k} x${v}`).join(", "), 200)}`);
      const load = Bun.spawnSync(["sysctl", "-n", "vm.loadavg", "hw.ncpu"], { stdout: "pipe", stderr: "ignore" }).stdout.toString().trim().replace(/\s+/g, " ");
      out.push(`the machine: load average and CPUs: ${load}`);
      const s = await takeSample(pid, join(root, `sample-${++n}.txt`));
      if (s.text === "") out.push(`sample of ${pid} gave no call graph: ${s.how}`);
      else {
        const top = heaviestMainStack(s.text);
        if (top === undefined) out.push(`sample (${s.how}) has no main thread in its call graph`);
        else {
          const leaf = top.frames.at(-1);
          tops.push(leaf === undefined || leaf.text.startsWith("???") ? "none (the top frame has no symbol)" : leaf.text);
          out.push(`sample (${s.how}, 1 s): ${top.thread}, ${top.total} samples; heaviest stack from its top frame down (count name):`);
          for (const f of top.frames.slice(-14).reverse()) out.push(`    ${f.count} ${cut(f.text, 200)}`);
          out.push(`  on top of a stack, all threads (samples, name): ${cut(topOfStack(s.text).join(" | "), 900)}`);
        }
      }
      const files = openFilesIn(pid, root);
      out.push(`files the engine has open in the row's folder (${files.length}): ${files.length === 0 ? "none" : cut(files.slice(0, 60).join(" | "), 4000)}`);
      const kids = Bun.spawnSync(["pgrep", "-P", String(pid)], { stdout: "pipe", stderr: "ignore" }).stdout.toString().trim().split("\n").filter((x) => x !== "");
      const names = kids.length === 0 ? [] : Bun.spawnSync(["ps", "-o", "pid=,etime=,comm=", "-p", kids.join(",")], { stdout: "pipe", stderr: "ignore" }).stdout.toString().trim().split("\n").map((l) => cut(l.trim(), 160));
      out.push(`children: ${names.length === 0 ? "none" : names.join(" | ")}`);
      return out;
    },
  };
}
