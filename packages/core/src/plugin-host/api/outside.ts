// P5 (the owner, 2026-11-15: "Yes, named on the card"): the programs of the user's a plugin's host half runs OUTSIDE the
// plugin sandbox, and the folders of the user's it reads.
//
// * `outside.run(program, args, opts)`: only a program its manifest names (`host.outside.programs`, a top-level plugin's,
//   each on its OK card with a warning) runs, and the daemon starts it, not the plugin's fenced process, so it runs with
//   the user's own access: their sign-ins, their Keychain, their files and their network. A bare name is found on the
//   user's PATH (the login shell's, which the daemon merged into its own); an absolute path is taken as it is. No shell:
//   `args` go to it as given. Its output comes back as text, each stream cut at `OUTSIDE_OUTPUT_MAX` bytes; its time is
//   60 s unless asked, at most 10 minutes, and it is killed when that runs out. `closeInputAfter` (with `input`) keeps its
//   input open after `input` is written, until its output holds that text; then the input closes and it has a short
//   grace (`OUTSIDE_CLOSE_GRACE_MS`) to end by itself, after which it is ended (not `timedOut`). Every run is one line in the daemon's
//   log (the plugin, the program and how it ended; never its arguments or its output).
// * "Of yours" holds (the reviewer's read 44): a program inside the MOSS home, the plugin's own folder or a folder
//   it can write (its picks with write access) is refused, whether named by its path or found on the PATH (a PATH
//   folder in one of those is skipped); the folder it runs in is the user's home unless asked, never in the MOSS home.
// * The folders (`host.outside.read`): `outsideReadFolders` turns them into real paths for the plugin's host process's
//   fence, read only, never inside the MOSS home (the fence's last denies, the Keychain's files and the tools'
//   credential files, still hold).
// * A program in one of the plugin's own downloads (`download:<name>/<path>`): the file that download placed, only while
//   its hash matched and the file is still the one checked (its size and modification time, `plugin-downloads/
//   program.ts`), reached through no link. It is the plugin's own file, so "of yours" doesn't apply; the list is the grant.
// * `outside.serve` / `outside.stop`: the servers its manifest lists (`host.outside.servers`), started as the person and
//   kept running by the engine (`outside-servers.ts`).
// * Everything else the plugin does stays fenced as before.
import { existsSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve, sep, win32 } from "node:path";
import { OUTSIDE_OUTPUT_MAX, OUTSIDE_TIMEOUT_MAX_MS, OUTSIDE_TIMEOUT_MS } from "@waifucave/moss-plugin-sdk/api-calls";
import { ContractError } from "../../contracts/common";
import type { PluginRecord } from "../../contracts/plugin-registry";
import { parseDownloadProgram, type PluginDownloads } from "../../plugin-downloads";
import { spawnPlan } from "../../agents/process/spawn-plan";
import type { PluginServers } from "./outside-servers";
import type { ApiHandlers } from "./router";

/** What a manifest names outside its sandbox (`host.outside`), as its record's manifest has it. */
export function outsideOf(record: Pick<PluginRecord, "manifest"> | undefined): { programs: string[]; read: string[]; servers: { name: string; program: string }[] } {
  const o = (record?.manifest as { host?: { outside?: { programs?: unknown; read?: unknown; servers?: unknown } } } | undefined)?.host?.outside;
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  const servers = (Array.isArray(o?.servers) ? (o.servers as unknown[]) : [])
    .filter((s): s is { name: string; program: string } => typeof s === "object" && s !== null && typeof (s as { name?: unknown }).name === "string" && typeof (s as { program?: unknown }).program === "string")
    .map((s) => ({ name: s.name, program: s.program }));
  return { programs: list(o?.programs), read: list(o?.read), servers };
}

/** Where a program named in `host.outside` is, for the engine to start it as the person: a file of one of the plugin's
 *  own downloads (checked, `downloadDir` its download's folder), or a program of the user's (found on the PATH or by its
 *  absolute path, never in MOSS's folder, the plugin's own or one it can write). Throws a `ContractError` saying why not. */
export function resolveOutsideProgram(
  program: string,
  ctx: { pluginId: string; record: Pick<PluginRecord, "manifest" | "folder"> | undefined },
  o: { mossHome: string; path: string | undefined; writable: readonly string[]; downloads?: Pick<PluginDownloads, "program"> },
): { at: string; downloadDir?: string } {
  const d = parseDownloadProgram(program);
  if (d !== undefined) {
    const all = (ctx.record?.manifest as { downloads?: Record<string, { sha256?: unknown }> } | undefined)?.downloads;
    const pin = all !== undefined && Object.hasOwn(all, d.name) ? all[d.name] : undefined;
    if (pin === undefined || typeof pin.sha256 !== "string") throw new ContractError("refused", `${program} names the download ${d.name}, which ${ctx.pluginId}'s manifest doesn't have`);
    if (o.downloads === undefined) throw new ContractError("refused", `a program in a download doesn't run here (no download store), so ${program} doesn't run`);
    const placed = o.downloads.program(ctx.pluginId, d.name, { sha256: pin.sha256 }, d.path);
    return { at: placed.path, downloadDir: placed.folder };
  }
  if (program.startsWith("download:")) throw new ContractError("invalid", `${program} isn't a file of one of its downloads: "download:", the download's name, "/" and a plain path in it`);
  const roots = notTheUsers({ mossHome: o.mossHome, ...(ctx.record?.folder !== undefined ? { folder: ctx.record.folder } : {}), writable: o.writable });
  const at = findProgram(program, o.path, roots);
  if (at === undefined) throw new ContractError("failed", `${program} isn't on your PATH`);
  // "Of yours": never a program in MOSS's folder, the plugin's own or one it can write, however it is reached.
  if (roots.some((r) => inside(real(at), r))) {
    throw new ContractError("refused", `${program} is in MOSS's folder, ${ctx.pluginId}'s own or one it can write, so it isn't a program of yours; it doesn't run`);
  }
  return { at };
}

/** A path as the manifest gives it (`~/…` or absolute), in the user's home. */
export function expandUserPath(p: string, userHome: string): string {
  return p === "~" ? userHome : p.startsWith("~/") ? join(userHome, p.slice(2)) : resolve(p);
}

const real = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};
/** Whether `p` is `root` or inside it. Windows paths compare without regard to case (`C:\Users` is `c:\users`). */
const inside = (p: string, root: string, windows: boolean = process.platform === "win32") => {
  const a = windows ? p.toLowerCase() : p;
  const r = windows ? root.toLowerCase() : root;
  return a === r || a.startsWith(r.endsWith(sep) ? r : r + sep);
};

/** The folders a plugin's host process reads outside its sandbox: its manifest's `host.outside.read`, in the user's home,
 *  as real paths; never the MOSS home or anything in it, and never the whole home. */
export function outsideReadFolders(record: Pick<PluginRecord, "manifest"> | undefined, o: { userHome: string; mossHome: string }): string[] {
  const home = real(o.userHome);
  const moss = real(o.mossHome);
  const out: string[] = [];
  for (const p of outsideOf(record).read) {
    const at = expandUserPath(p, o.userHome);
    const r = real(at);
    // Never the whole home or a folder that holds it (`/Users`), never MOSS's home, in it or holding it.
    if (r === "/" || inside(home, r) || inside(r, moss) || inside(moss, r)) continue;
    out.push(r);
    if (r !== at) out.push(at);
  }
  return [...new Set(out)];
}

/** What Windows runs by name: `PATHEXT`'s programs MOSS can start (`.exe`, `.com`, and `.cmd`/`.bat` through `cmd.exe`), in its order. */
function windowsExtensions(pathext: string | undefined): string[] {
  const listed = (pathext ?? "").split(";").map((e) => e.trim().toLowerCase()).filter((e) => /^\.(exe|com|cmd|bat)$/.test(e));
  return listed.length > 0 ? [...new Set(listed)] : [".com", ".exe", ".bat", ".cmd"];
}

/** The value of an environment variable by its name as the platform spells it: on Windows a copy of the environment
 *  keeps the spelling the system gave (`Path`, not `PATH`), and names are case-insensitive. */
export function envValue(env: Readonly<Record<string, string | undefined>>, name: string, windows: boolean = process.platform === "win32"): string | undefined {
  if (!windows) return env[name];
  const key = Object.keys(env).find((k) => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : env[key];
}

/** Where a named program is: an absolute path as it is; a bare name, the first executable file of that name on `PATH`,
 *  skipping any PATH folder inside one of `skip` (the MOSS home, the plugin's own folder and what it can write).
 *  On Windows the folders are split on `;`, the name is tried with each of `PATHEXT`'s program extensions (`.exe`,
 *  `.com`, `.cmd`, `.bat`; one that already has one is tried as it is), and there is no execute bit to look for. */
export function findProgram(name: string, path: string | undefined, skip: readonly string[] = [], o: { platform?: NodeJS.Platform; pathext?: string } = {}): string | undefined {
  const windows = (o.platform ?? process.platform) === "win32";
  if ((windows ? win32 : { isAbsolute }).isAbsolute(name)) return name;
  const roots = skip.map(real);
  const extensions = windows ? windowsExtensions(o.pathext ?? envValue(process.env, "PATHEXT", true)) : [""];
  const names = windows ? [...(extensions.some((e) => name.toLowerCase().endsWith(e)) ? [name] : []), ...extensions.map((e) => name + e)] : [name];
  for (const raw of (path ?? "").split(windows ? ";" : ":")) {
    const dir = windows ? raw.trim().replace(/^"(.*)"$/, "$1") : raw;
    if (dir === "" || !(windows ? win32 : { isAbsolute }).isAbsolute(dir)) continue;
    const d = real(dir);
    if (roots.some((r) => inside(d, r, windows))) continue;
    for (const n of names) {
      const at = join(dir, n);
      try {
        const st = statSync(at);
        if (st.isFile() && (windows || (st.mode & 0o111) !== 0)) return at;
      } catch { /* not here */ }
    }
  }
  return undefined;
}

/** Reads a stream to text, keeping at most `max` bytes. `onText`, when given, sees every chunk as text (all of it, also
 *  what the cap drops) as it arrives. */
async function capped(stream: ReadableStream<Uint8Array> | null | undefined, max: number, onText?: (text: string) => void): Promise<{ text: string; cut: boolean }> {
  if (stream === null || stream === undefined) return { text: "", cut: false };
  const parts: Uint8Array[] = [];
  let kept = 0;
  let cut = false;
  const decoder = onText === undefined ? undefined : new TextDecoder();
  for await (const chunk of stream as unknown as AsyncIterable<Uint8Array>) {
    if (decoder !== undefined) onText?.(decoder.decode(chunk, { stream: true }));
    if (kept >= max) { cut = true; continue; }
    const take = chunk.subarray(0, max - kept);
    if (take.length < chunk.length) cut = true;
    parts.push(take);
    kept += take.length;
  }
  return { text: new TextDecoder().decode(Buffer.concat(parts)), cut };
}

/** The environment a program outside the sandbox gets: the daemon's, which is the user's (their login PATH merged in),
 *  without MOSS's own variables. */
export function userEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !(process.platform === "win32" ? /^(MOSS|WAIFUCAVE)_/i : /^(MOSS|WAIFUCAVE)_/).test(k)) env[k] = v;
  return env;
}

/** The folders a plugin's program may never be in, for "of yours" to hold: the MOSS home, the plugin's own folder,
 *  and the folders it can write (its picks with write access), as real paths. */
export function notTheUsers(o: { mossHome: string; folder?: string; writable?: readonly string[] }): string[] {
  return [...new Set([o.mossHome, ...(o.folder !== undefined ? [o.folder] : []), ...(o.writable ?? [])].map(real))];
}

/** Where a program runs, and what a plugin's folders are judged against, when the daemon names no user home (a test's,
 *  or a daemon not on its default home): an empty folder in the temp area (never MOSS's own, which a program may not run
 *  in), not the real one. The daemon passes the user's home for the one on its default home (`daemon.ts`). */
export function noUserHome(): string {
  const dir = join(tmpdir(), "moss-no-user-home");
  try { mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch { /* the folder check below says so */ }
  return dir;
}

/** How long a program gets to end by itself after `closeInputAfter` saw its text and the input was closed. */
export const OUTSIDE_CLOSE_GRACE_MS = 2_000;
/** The longest `closeInputAfter` text. */
const CLOSE_AFTER_MAX = 1_000;

export function outsideApi(o: {
  userHome?: string; mossHome: string; log?: (line: string) => void; path?: () => string | undefined; writable?: (pluginId: string) => readonly string[];
  /** The engine's download store: a program in one of the plugin's downloads (`download:<name>/<path>`) runs only with it. */
  downloads?: Pick<PluginDownloads, "program">;
}): ApiHandlers {
  const userHome = o.userHome ?? noUserHome();
  const moss = real(o.mossHome);
  return {
    "outside.run": async (ctx, args) => {
      const program = args[0];
      if (typeof program !== "string" || program === "") throw new ContractError("invalid", "outside.run takes the program's name as its manifest names it");
      const named = outsideOf(ctx.record).programs;
      if (!named.includes(program)) {
        throw new ContractError("refused", `${program} isn't a program ${ctx.pluginId} names outside its sandbox (host.outside.programs), so it doesn't run there`);
      }
      const argv = args[1] === undefined ? [] : args[1];
      if (!Array.isArray(argv) || argv.some((a) => typeof a !== "string")) throw new ContractError("invalid", "outside.run's arguments are a list of strings");
      const opts = (args[2] ?? {}) as { cwd?: unknown; input?: unknown; timeoutMs?: unknown; closeInputAfter?: unknown };
      const cwd = typeof opts.cwd === "string" && opts.cwd !== "" ? expandUserPath(opts.cwd, userHome) : userHome;
      if (!existsSync(cwd)) throw new ContractError("invalid", `outside.run's folder ${opts.cwd as string} isn't there`);
      if (inside(real(cwd), moss)) throw new ContractError("refused", `outside.run doesn't run a program in MOSS's own folder (${opts.cwd as string})`);
      const timeoutMs = typeof opts.timeoutMs === "number" && Number.isFinite(opts.timeoutMs) ? Math.min(OUTSIDE_TIMEOUT_MAX_MS, Math.max(1_000, Math.floor(opts.timeoutMs))) : OUTSIDE_TIMEOUT_MS;
      const env = userEnv();
      const { at } = resolveOutsideProgram(program, ctx, { mossHome: o.mossHome, path: o.path?.() ?? envValue(env, "PATH"), writable: o.writable?.(ctx.pluginId) ?? [], ...(o.downloads !== undefined ? { downloads: o.downloads } : {}) });
      // `closeInputAfter`: the program's input stays open after `input` is written, until its output holds this text.
      const closeAfter = opts.closeInputAfter;
      if (closeAfter !== undefined) {
        if (typeof closeAfter !== "string" || closeAfter === "" || closeAfter.length > CLOSE_AFTER_MAX) throw new ContractError("invalid", `outside.run's closeInputAfter is a text of 1 to ${CLOSE_AFTER_MAX} characters`);
        if (typeof opts.input !== "string") throw new ContractError("invalid", "outside.run's closeInputAfter needs an input");
      }
      let timedOut = false;
      const held = typeof closeAfter === "string";
      // A `.cmd` or `.bat` (an npm bin's shim) runs through `cmd.exe` with each part quoted, as every other program MOSS starts does.
      let plan: ReturnType<typeof spawnPlan>;
      try {
        plan = spawnPlan(at, argv as string[]);
      } catch (err) {
        throw new ContractError("invalid", `outside.run can't pass ${program} those arguments: ${err instanceof Error ? err.message : String(err)}`);
      }
      const child = Bun.spawn([plan.file, ...plan.args], {
        windowsVerbatimArguments: plan.verbatim,
        cwd, env, stdin: held ? "pipe" : typeof opts.input === "string" ? new TextEncoder().encode(opts.input) : "ignore", stdout: "pipe", stderr: "pipe",
      });
      const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, timeoutMs);
      let graceTimer: ReturnType<typeof setTimeout> | undefined;
      let onText: ((text: string) => void) | undefined;
      if (held) {
        const sink = child.stdin as unknown as { write(d: string): unknown; flush(): unknown; end(): unknown };
        const closeInput = () => { try { sink.end(); } catch { /* the program already ended */ } };
        try { sink.write(opts.input as string); sink.flush(); } catch { /* the program already ended */ }
        let seen = "";
        let closed = false;
        onText = (text) => {
          if (closed) return;
          const joined = seen + text;
          if (joined.includes(closeAfter)) {
            closed = true;
            closeInput();
            graceTimer = setTimeout(() => child.kill("SIGKILL"), OUTSIDE_CLOSE_GRACE_MS);
          } else {
            // The tail that could still begin the text (nothing, for a one-character text: `slice(-0)` would keep it all).
            seen = closeAfter.length > 1 ? joined.slice(-(closeAfter.length - 1)) : "";
          }
        };
      }
      try {
        const [out, err, code] = await Promise.all([capped(child.stdout, OUTSIDE_OUTPUT_MAX, onText), capped(child.stderr, OUTSIDE_OUTPUT_MAX), child.exited]);
        const ended = timedOut ? "its time ran out" : child.signalCode !== null && child.signalCode !== undefined ? `signal ${child.signalCode}` : `exit ${code}`;
        o.log?.(`[plugins] ${ctx.pluginId} ran ${program} outside its sandbox: ${ended}`);
        return {
          code: child.signalCode !== null && child.signalCode !== undefined ? null : code,
          stdout: out.text, stderr: err.text,
          ...(out.cut || err.cut ? { truncated: true } : {}),
          ...(timedOut ? { timedOut: true } : {}),
        };
      } finally {
        clearTimeout(timer);
        if (graceTimer !== undefined) clearTimeout(graceTimer);
      }
    },
  };
}

/** `outside.serve` and `outside.stop`, served by the engine's supervisor of plugins' servers (`outside-servers.ts`). The
 *  plugin host composes them beside `outsideApi` (until it does, the catalog marks both not served yet). */
export function outsideServersApi(servers: Pick<PluginServers, "serve" | "stop">): ApiHandlers {
  return {
    "outside.serve": (ctx, args) => servers.serve(ctx, args[0], args[1], args[2]),
    "outside.stop": async (ctx, args) => {
      const name = args[0];
      if (typeof name !== "string" || name === "") throw new ContractError("invalid", "outside.stop takes a server's name");
      servers.stop(ctx.pluginId, name, "its plugin stopped it");
    },
  };
}
