// How the engine runs git for a coding session's folder, two ways:
// - `readGit`: a read. No optional locks (it never writes the index), no fsmonitor, and the person's global and system
//   config and their attributes file out of the picture (see `diff.ts`'s header for what that leaves), but for how they have
//   line ends (`lineEnds`): without it every file of a Windows checkout reads as changed, each of its lines.
// - `personGit`: what the person pressed (switching a branch, pushing one): their own git, with their own config and
//   sign-ins, but never a question: no terminal, no password window. What it says goes to the caller, never to a log.
import { gitProgram } from "../../platform/git-program";

const GIT_TIMEOUT_MS = 15_000;
/** A read that takes this long is said in the engine's log: which command, and whether git itself was slow or its output stayed open after it. */
const SLOW_READ_MS = 3_000;
const BEAT_MS = 50;
/** How many reads run at once; the others wait their turn. On Windows a program takes long to start, and many together hold each other up for seconds. */
const AT_ONCE = process.platform === "win32" ? 4 : 16;
let reading = 0;
const waiting: (() => void)[] = [];
/** How many programs `readGit` has started, for a row to count. */
export let gitReads = 0;
const SAID_MAX = 16_000;

const LINE_ENDS_MS = 30_000;
const ends = new Map<string, { at: number; args: Promise<string[]> }>();

/** The person's line-end settings as their own git has them in `dir` (`core.autocrlf` and `core.eol`, the repository's before their
 *  own before the system's), as arguments. Git for Windows sets `autocrlf`, so a checkout there has other bytes than its commits.
 *  Asked again after half a minute. */
export function lineEnds(dir: string): Promise<string[]> {
  const now = Date.now();
  const had = ends.get(dir);
  if (had !== undefined && now - had.at < LINE_ENDS_MS) return had.args;
  for (const [d, e] of ends) if (now - e.at >= LINE_ENDS_MS) ends.delete(d);
  const args = personGit(dir, ["config", "--get-regexp", "^core\\.(autocrlf|eol)$"], GIT_TIMEOUT_MS).then((r) => {
    const set = new Map<string, string>();
    for (const l of r.ok ? r.out.split(/\r?\n/) : []) {
      const m = /^core\.(autocrlf|eol)(?: (true|false|yes|no|on|off|1|0|input|lf|crlf|native))?$/i.exec(l.trim());
      // Named with no value is git's way to say true. The last one said is the one in force.
      if (m) set.set(m[1]!.toLowerCase(), (m[2] ?? "true").toLowerCase());
    }
    return [...set].flatMap(([k, v]) => ["-c", `core.${k}=${v}`]);
  });
  ends.set(dir, { at: now, args });
  return args;
}

/** What that comes to: `every`, git takes \r\n out of any text file it keeps, else only out of those the repository calls text;
 *  `crlf`, it writes them to the folder with \r\n. */
export async function lineEndsOf(dir: string): Promise<{ every: boolean; crlf: boolean }> {
  const said = (k: string, all: string[]) => all.find((a) => a.startsWith(`core.${k}=`))?.slice(k.length + 6);
  const args = await lineEnds(dir);
  const auto = said("autocrlf", args) ?? "false", eol = said("eol", args) ?? "native";
  const on = /^(true|yes|on|1)$/.test(auto);
  return { every: on || auto === "input", crlf: on || (auto !== "input" && (eol === "crlf" || (eol === "native" && process.platform === "win32"))) };
}

/** Whether git writes this folder's text files with other line ends than it keeps them. */
export async function convertsLineEnds(dir: string): Promise<boolean> { return (await lineEndsOf(dir)).every; }

/** A read is over: the next one that waits takes its place. */
function done(): void { const next = waiting.shift(); if (next !== undefined) next(); else reading--; }

/** How long after its program's end an output still counts as open, once nothing more comes. */
const LAST_WORDS_MS = 1_000;
/**
 * A program's output, read to its end, or until the program has ended and nothing more came for a second. Something else can hold the output open for as long as it
 * lives: what the program started and left behind, and on Windows any program another thread starts in the same moment, which inherits it. Waited for to its close,
 * a turn stood still for good, for the time limit ends only the program.
 */
async function* outputOf(proc: { exited: Promise<number> }, stream: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  const reader = stream.getReader();
  let quiet: ReturnType<typeof setTimeout> | undefined, over = false, ended = false;
  const listen = (): void => { clearTimeout(quiet); if (ended && !over) quiet = setTimeout(() => void reader.cancel().catch(() => {}), LAST_WORDS_MS); };
  const end = (): void => { ended = true; listen(); };
  void proc.exited.then(end, end);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      listen();
      yield value;
    }
  } finally { over = true; clearTimeout(quiet); }
}

/** One git command in `dir`: its output, or undefined when it failed (or ran too long, or said too much). */
export async function readGit(dir: string, args: string[], maxBytes = 4 * 1024 * 1024): Promise<{ out: string; cut: boolean } | undefined> {
  const env: Record<string, string> = {};
  for (const k of ["PATH", "HOME", "USER", "TMPDIR", "SYSTEMROOT"]) if (process.env[k] !== undefined) env[k] = process.env[k]!;
  env.GIT_OPTIONAL_LOCKS = "0";
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.GIT_CONFIG_GLOBAL = "/dev/null";
  env.GIT_TERMINAL_PROMPT = "0";
  env.LC_ALL = "C";
  const asked = performance.now();
  if (reading >= AT_ONCE) await new Promise<void>((go) => waiting.push(go)); else reading++;
  const waited = performance.now() - asked, others = reading - 1;
  // How late this thread's own clock is meanwhile: an end that isn't heard isn't git's slowness.
  let beat = performance.now(), late = 0;
  const clock = setInterval(() => { const t = performance.now(); late = Math.max(late, t - beat - BEAT_MS); beat = t; }, BEAT_MS);
  const own = await lineEnds(dir).catch(() => []);
  gitReads++;
  const begun = performance.now();
  let ended: number | undefined;
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    // (Without `windowsHide`: an installed engine on Windows has a console without a window, which its gits share. The flag makes a new one for each, 9 ms for one git
    // and 25 for six at once.)
    proc = Bun.spawn([gitProgram(), "--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.quotepath=false", "-c", "core.attributesFile=/dev/null", ...own, ...args], { cwd: dir, env, stdin: "ignore", stdout: "pipe", stderr: "ignore" });
  } catch {
    clearInterval(clock);
    done();
    return undefined;
  }
  const timer = setTimeout(() => proc.kill(), GIT_TIMEOUT_MS);
  void proc.exited.then(() => { ended = performance.now(); }, () => {});
  try {
    const chunks: Uint8Array[] = [];
    let size = 0;
    let cut = false;
    for await (const value of outputOf(proc, proc.stdout as ReadableStream<Uint8Array>)) {
      if (size + value.length > maxBytes) {
        cut = true;
        proc.kill();
        break;
      }
      chunks.push(value);
      size += value.length;
    }
    const code = await proc.exited;
    if (!cut && code !== 0) return undefined;
    return { out: Buffer.concat(chunks).toString("utf8"), cut };
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
    clearInterval(clock);
    done();
    const over = performance.now();
    if (over - asked >= SLOW_READ_MS) console.error(`[git] ${new Date().toISOString()} a read (${args[0]}) took ${Math.round(over - asked)} ms: its turn ${Math.round(waited)}, the line ends ${Math.round(begun - asked - waited)}, git ${ended === undefined ? "not ended" : Math.round(ended - begun)}, its output after it ${ended === undefined ? "-" : Math.max(0, Math.round(over - ended))}; beside ${others} others, this thread up to ${Math.round(late)} ms late`);
  }
}

/** The person's own git in `dir`, bounded: whether it worked, and what it said when it didn't. */
export async function personGit(dir: string, args: string[], timeoutMs = 120_000, more: { signal?: AbortSignal; said?: (text: string) => void; env?: Record<string, string>; input?: string; maxBytes?: number; spawned?: (pid: number) => void } = {}): Promise<{ ok: boolean; out: string; err: string }> {
  return run([gitProgram(), ...args], { cwd: dir, timeoutMs, ...more });
}

/** One program with the environment a person's tool needs, no terminal and no way to ask. `input` goes to its stdin; `said`
 *  hears what it says on stderr as it says it (its progress); `signal` ends it. A program that isn't there answers `missing`. */
export async function run(argv: string[], o: { cwd?: string; timeoutMs: number; input?: string; maxBytes?: number; signal?: AbortSignal; said?: (text: string) => void; /** Its process, as it starts. */ spawned?: (pid: number) => void; /** More of its environment, over the usual. */ env?: Record<string, string> }): Promise<{ ok: boolean; out: string; err: string; missing?: boolean }> {
  const env: Record<string, string> = {};
  for (const k of ["PATH", "HOME", "USER", "LOGNAME", "TMPDIR", "SHELL", "SSH_AUTH_SOCK", "XDG_CONFIG_HOME", "GH_CONFIG_DIR", "SYSTEMROOT", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "HOMEDRIVE", "HOMEPATH", "TEMP", "TMP", "PATHEXT", "COMSPEC"]) if (process.env[k] !== undefined) env[k] = process.env[k]!;
  Object.assign(env, { GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", SSH_ASKPASS_REQUIRE: "never", GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1", LC_ALL: "C", ...o.env });
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn(argv, { ...(o.cwd === undefined ? {} : { cwd: o.cwd }), env, stdin: o.input === undefined ? "ignore" : new TextEncoder().encode(o.input), stdout: "pipe", stderr: "pipe" });
  } catch {
    return { ok: false, out: "", err: "", missing: true };
  }
  o.spawned?.(proc.pid);
  const timer = setTimeout(() => proc.kill(), o.timeoutMs);
  const end = () => proc.kill();
  if (o.signal?.aborted === true) end();
  else o.signal?.addEventListener("abort", end, { once: true });
  const read = async (stream: ReadableStream<Uint8Array>, max: number, said?: (text: string) => void): Promise<string> => {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const value of outputOf(proc, stream)) {
      size += value.length;
      // Read on to its end, so the program never waits on a full pipe; only what fits is kept.
      if (size <= max) chunks.push(value);
      // A program that tells its progress says its last words at the end: those are the ones kept.
      else if (said !== undefined) { chunks.push(value); while (chunks.length > 1 && chunks.reduce((n, c) => n + c.length, 0) > max) chunks.shift(); }
      said?.(new TextDecoder().decode(value));
    }
    return Buffer.concat(chunks).toString("utf8");
  };
  try {
    const [out, err, code] = await Promise.all([read(proc.stdout as ReadableStream<Uint8Array>, o.maxBytes ?? 1024 * 1024), read(proc.stderr as ReadableStream<Uint8Array>, SAID_MAX, o.said), proc.exited]);
    return { ok: code === 0, out, err };
  } catch {
    return { ok: false, out: "", err: "" };
  } finally {
    clearTimeout(timer);
    o.signal?.removeEventListener("abort", end);
  }
}
