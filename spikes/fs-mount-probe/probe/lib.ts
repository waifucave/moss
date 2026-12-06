// Shared pieces of the mount probe (spikes/fs-mount-probe): running commands as the probe's own
// unprivileged account with hard timeouts that never wait on a hung child, starting the stand-in
// servers, and recording facts as `[probe] key=value` lines plus one JSON file.
//
// Guard: this file refuses to run anywhere but a GitHub runner with the probe's opt-in set. Nothing
// here may ever mount, serve or install on a developer's machine.
import fs from "node:fs";
import path from "node:path";

if (process.env.GITHUB_ACTIONS !== "true" || process.env.MOSS_FS_MOUNT_PROBE !== "1") {
  console.error("fs-mount-probe runs only on a GitHub runner with MOSS_FS_MOUNT_PROBE=1");
  process.exit(2);
}

export const env = (k: string, d?: string): string => {
  const v = process.env[k] ?? d;
  if (v === undefined) throw new Error(`missing ${k}`);
  return v;
};
export const OUT = env("FSP_OUT");
export const ACTOR = env("FSP_ACTOR", "");
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const results: Record<string, unknown> = {};
export function fact(key: string, value: unknown): void {
  results[key] = value;
  const text = typeof value === "string" ? value : JSON.stringify(value);
  console.log(`[probe] ${key}=${text}`);
  try {
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(path.join(OUT, `results-${process.env.FSP_LABEL ?? process.platform}.json`), JSON.stringify(results, null, 2));
  } catch {}
}

export type As = "actor" | "runner" | "root";

export interface Done { code: number | null; out: string; ms: number; timedOut: boolean }

export interface Bg {
  pid: number;
  started: number;
  done: Done | undefined;
  out(): string;
  kill(sig?: NodeJS.Signals | number): void;
  wait(ms: number): Promise<Done | undefined>;
}

function argv(cmd: string, as: As): string[] {
  if (as === "actor") return ["sudo", "-n", "-u", ACTOR, "-H", "/bin/bash", "-c", cmd];
  if (as === "root") return ["sudo", "-n", "/bin/bash", "-c", cmd];
  return ["/bin/bash", "-c", cmd];
}

/** Starts a command and collects its output without ever blocking on it. */
export function bg(cmd: string, as: As = "actor"): Bg {
  const started = performance.now();
  const p = Bun.spawn({ cmd: argv(cmd, as), stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  let buf = "";
  const pump = async (s: ReadableStream<Uint8Array>) => {
    const r = s.getReader();
    try {
      for (;;) {
        const { done, value } = await r.read();
        if (done) break;
        buf += new TextDecoder().decode(value);
        if (buf.length > 200_000) buf = buf.slice(-100_000);
      }
    } catch {}
  };
  void pump(p.stdout as ReadableStream<Uint8Array>);
  void pump(p.stderr as ReadableStream<Uint8Array>);
  const h: Bg = {
    pid: p.pid,
    started,
    done: undefined,
    out: () => buf,
    kill: (sig = 9) => { try { p.kill(sig as number); } catch {} },
    wait: async (ms) => {
      await Promise.race([p.exited, sleep(ms)]);
      return h.done;
    },
  };
  void p.exited.then((code) => { h.done = { code, out: buf, ms: Math.round(performance.now() - started), timedOut: false }; });
  return h;
}

/** Runs a command; past timeoutMs it is killed and reported as timed out (its output so far kept). */
export async function sh(cmd: string, o: { as?: As; timeoutMs?: number } = {}): Promise<Done> {
  const h = bg(cmd, o.as ?? "runner");
  const d = await h.wait(o.timeoutMs ?? 120_000);
  if (d) {
    await sleep(20);
    return { ...d, out: h.out() };
  }
  h.kill(9);
  return { code: null, out: h.out(), ms: Math.round(performance.now() - h.started), timedOut: true };
}

/** A short form of a result for a fact. */
export function brief(d: Done, n = 300): Record<string, unknown> {
  return { code: d.code, ms: d.ms, timedOut: d.timedOut, out: d.out.trim().slice(0, n) };
}

/** Starts a server that announces itself with one JSON line, and returns it with the announcement. */
export async function announced(cmd: string, as: As, ms = 20_000): Promise<{ h: Bg; a: any }> {
  const h = bg(cmd, as);
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const line = h.out().split("\n").find((l) => l.trim().startsWith("{"));
    if (line) return { h, a: JSON.parse(line) };
    if (h.done) break;
    await sleep(50);
  }
  h.kill(9);
  throw new Error(`no announcement from: ${cmd}\n${h.out().slice(-800)}`);
}

export async function ctl(port: number, p: string, post = false): Promise<any> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, { method: post ? "POST" : "GET", signal: AbortSignal.timeout(5000) });
    return await r.json();
  } catch (e) {
    return { error: String(e) };
  }
}

/** Runs `fn`, recording a thrown error as the fact instead of stopping the probe. */
export async function step(name: string, fn: () => Promise<void>): Promise<void> {
  console.log(`::group::${name}`);
  const t = performance.now();
  try {
    await fn();
  } catch (e) {
    fact(`${name}.error`, String((e as Error)?.stack ?? e).slice(0, 1500));
  }
  console.log(`[probe] ${name}.stepSeconds=${Math.round((performance.now() - t) / 100) / 10}`);
  console.log("::endgroup::");
}

export function save(): void {
  fact("savedAt", new Date().toISOString());
}
