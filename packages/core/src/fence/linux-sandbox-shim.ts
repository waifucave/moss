// The Linux sandbox's pre-exec shim: runs the command under bwrap, supervised by user-notify. A worker thread
// installs the filter and spawns bwrap under it (a single thread can never install-then-spawn: its own spawn
// would trap with nobody to answer); this thread never installs it, so spawning it is safe, and supervises every
// trapped call. Both threads share the fd table, so the listener the worker's install returns is usable here with
// no fd passing.
//
// Fail closed: if the supervisor can't start (no library, no filter for this arch, no worker, the 10 s install
// timeout, a refused install), the sandbox never runs the command. The shim exits 127 with a `(closed)` marker;
// the fenced process maps that to a refusal. A command that prints the marker and exits 127 only refuses itself.
// Usage: `shim <bwrap> <bwrap args...>`, with the supervised folders as JSON in `MOSS_SUPERVISED_FILES` and
// bwrap's seccomp filter on fd 3.
import { closeSync, writeSync } from "node:fs";
import { COMPILED_SUPERVISOR_WORKER_ENTRY, inCompiledBinary, SHIM_ARG } from "./linux-fence-args";
import { becomeSubreaper, reapAdopted, setSuperviseIdleHook, buildHeldIndex, loadBoundSockets, openSupervisorLib, refusedSockets, setTableChannel, supervise, supervisorSelfRefusal } from "./linux-supervisor";
import { recvAll } from "./socket-table";
import { unixSocketNoteText } from "./unix-socket-note";
import { SupervisorState, type SupervisorRequest } from "./linux-supervisor-worker";

/** The shim's closed marker (stderr) and exit code: the fenced process refuses the run on both together. */
export const SUPERVISOR_CLOSED_MARKER = "moss: no user-notification supervisor here (closed)";
const CLOSED_CODE = 127;

const shimArgs = (): string[] => process.argv.slice(process.argv[2] === SHIM_ARG ? 3 : 2);

/** The engine's proof that THIS program started (the engine passes one pipe end and `MOSS_SHIM_READY=<fd>:<nonce>`): the nonce, written
 *  once the filter is installed and before the command runs, then the end is closed. The command never holds that end (it is not in
 *  the fds handed to bwrap), so nothing it prints can stand in for it. A binary that read this program's path as an argument and printed
 *  its help never writes it, and the engine refuses the run. */
function reportReady(spec: string | undefined): void {
  const m = /^(\d+):([0-9a-f-]{16,})$/.exec(spec ?? "");
  if (m === null) return;
  const fd = Number(m[1]);
  try { writeSync(fd, `${m[2]}\n`); } catch { /* the engine sees no nonce and refuses */ }
  try { closeSync(fd); } catch { /* gone */ }
}

/** INNER mode (`--inner`): this program runs INSIDE the agent runtime's bubblewrap, as `shim --inner --roots <json> [--ready-fd N] -- <command…>`. The
 *  runtime's own seccomp filter (the supervised form: stream and seqpacket Unix sockets pass, datagrams don't) is already on; this program
 *  decides `bind` and `connect` by the resolved path (only inside `--roots`), runs the command under that and exits with its code.
 *  Fail closed: where the supervisor can't start it exits 125 with one line on stderr and writes no ready byte, so the runtime reports "the
 *  sandbox could not start" and the command never ran. It is not dumpable (the command, in the same uid and a new pid namespace, can't read
 *  its memory) and the command's refused sockets are told on stderr at the end, with the path. */
async function inner(args: string[]): Promise<number> {
  const stop = args.indexOf("--");
  const flags = stop < 0 ? args : args.slice(0, stop);
  const command = stop < 0 ? [] : args.slice(stop + 1);
  const flag = (name: string): string | undefined => { const i = flags.indexOf(name); return i >= 0 ? flags[i + 1] : undefined; };
  const failed = (why: string): number => { console.error(`moss: the sandbox's socket supervisor could not start (${why}); nothing ran`); return 125; };
  if (command.length === 0) return failed("no command");
  let roots: string[] = [];
  try { const v = JSON.parse(flag("--roots") ?? "[]") as unknown; roots = Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.startsWith("/")) : []; } catch { return failed("bad roots"); }
  if (roots.length === 0) return failed("no folder for the command's sockets");
  const lib = openSupervisorLib();
  if (lib === null) return failed("no ffi or libc");
  const refusal = supervisorSelfRefusal();
  if (refusal !== null) return failed(`the supervisor ${refusal}`);
  lib.prctl(4 /* PR_SET_DUMPABLE */, 0, 0, 0, 0);
  // Subreaper: a command that daemonizes (forks twice, the middle one exits: tmux, ssh-agent, a dev server) would be re-parented to the pid namespace's init, no longer our descendant, and Yama's
  // ptrace_scope=1 would refuse the supervisor's read of its `bind` address (answered as a bad pointer). Adopted here instead; `reapAdopted` collects them.
  if (!becomeSubreaper(lib)) console.error("moss: the socket supervisor could not become a subreaper; a command that daemonizes may get an error on its sockets");
  let worker: Worker | null = null;
  try { worker = new Worker(inCompiledBinary() ? COMPILED_SUPERVISOR_WORKER_ENTRY : new URL("./linux-supervisor-worker.ts", import.meta.url).href); } catch { worker = null; }
  if (worker === null) return failed("no worker thread");
  const shared = new SharedArrayBuffer(16);
  const state = new Int32Array(shared);
  const env = { ...process.env } as Record<string, string>;
  const req: SupervisorRequest = { argv: command, env, seccompFd: -1, shared, sockets: true, socketsOnly: true };
  worker.postMessage(req);
  const started = Date.now();
  while (Atomics.load(state, 0) === SupervisorState.Waiting && Date.now() - started < 10_000) await Bun.sleep(10);
  const s = Atomics.load(state, 0);
  if (s === SupervisorState.Unsupported || s === SupervisorState.Waiting) {
    try { worker.terminate(); } catch { /* gone */ }
    return failed(s === SupervisorState.Waiting ? "the 10 s install wait ran out" : "the filter install was refused");
  }
  const listener = Atomics.load(state, 2);
  const readyFd = flag("--ready-fd");
  if (readyFd !== undefined && /^\d+$/.test(readyFd)) { try { writeSync(Number(readyFd), "x"); } catch { /* the runtime sees no byte and refuses */ } try { closeSync(Number(readyFd)); } catch { /* gone */ } }
  setSuperviseIdleHook(() => reapAdopted(lib, Atomics.load(state, 3)));
  try {
    await supervise(lib, listener, [], () => Atomics.load(state, 0) === SupervisorState.Done, null, roots, -1);
  } finally {
    setSuperviseIdleHook(null);
    try { worker.terminate(); } catch { /* gone */ }
  }
  const code = Atomics.load(state, 1);
  if (code !== 0) { const note = unixSocketNoteText(refusedSockets(), roots); if (note !== null) process.stderr.write(note); }
  return code;
}

async function main(): Promise<number> {
  if (shimArgs()[0] === "--inner") return await inner(shimArgs().slice(1));
  const [bwrap, ...args] = shimArgs();
  if (bwrap === undefined) {
    console.error("moss: the sandbox shim needs bwrap's path and arguments");
    return 127;
  }
  const unsafe: string[] = JSON.parse(process.env.MOSS_SUPERVISED_FILES ?? "[]") as string[];
  // The held NAMES of the mode where MOSS makes nothing in the home (`{ home, paths }`), or none: the older mode supervises the files above only.
  const heldSpec = JSON.parse(process.env.MOSS_HELD_NAMES ?? "null") as { home: string; paths: string[] } | null;
  const held = heldSpec === null ? null : buildHeldIndex(heldSpec.home, heldSpec.paths);
  // The folders a command's own Unix sockets may live in, or none: `bind` and `connect` are then left to the filter's blanket refusal of Unix sockets (the older mode).
  const socketRoots: string[] = (() => { try { const v = JSON.parse(process.env.MOSS_SOCKET_ROOTS ?? "[]") as unknown; return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.startsWith("/")) : []; } catch { return []; } })();
  const closed = (why: string): number => {
    console.error(`${SUPERVISOR_CLOSED_MARKER}: ${why}`);
    return CLOSED_CODE;
  };
  const lib = openSupervisorLib();
  if (lib === null) return closed("no ffi or libc");
  const refusal = supervisorSelfRefusal();
  if (refusal !== null) return closed(`the supervisor ${refusal}`);
  // The worker installs the filter and spawns under it; this thread supervises. Fds 0-2 are runCommand's pipes
  // and fd 3 bwrap's seccomp filter: this thread never touches a trapped call, so spawning it is safe.
  let worker: Worker | null = null;
  try {
    worker = new Worker(inCompiledBinary() ? COMPILED_SUPERVISOR_WORKER_ENTRY : new URL("./linux-supervisor-worker.ts", import.meta.url).href);
  } catch {
    worker = null;
  }
  if (worker === null) return closed("no worker thread");
  const shared = new SharedArrayBuffer(16);
  const flag = new Int32Array(shared);
  // The credential broker's pipes, when the run has them (`MOSS_SANDBOX_EXTRA_FDS`, "4,5"): passed to bwrap at the same
  // numbers. The variable itself stays out of the command's environment.
  const env = { ...process.env } as Record<string, string>;
  const extraFds = (env.MOSS_SANDBOX_EXTRA_FDS ?? "").split(",").filter((s) => /^\d+$/.test(s)).map(Number).filter((n) => n > 3);
  delete env.MOSS_SANDBOX_EXTRA_FDS;
  delete env.MOSS_SOCKET_ROOTS;
  // Where a refused socket's path is reported (the engine's pipe, one end passed to this program only: the command never holds it).
  const notesFd = /^\d+$/.test(env.MOSS_SOCKET_NOTES ?? "") ? Number(env.MOSS_SOCKET_NOTES) : -1;
  delete env.MOSS_SOCKET_NOTES;
  const readySpec = env.MOSS_SHIM_READY; // the command's environment never carries it
  delete env.MOSS_SHIM_READY;
  // The session's table of sockets (`socket-table.ts`): the engine's end already sent what it holds; load it before the command runs, and send each new socket down the same channel.
  const tableFd = /^\d+$/.test(env.MOSS_SOCKET_TABLE ?? "") ? Number(env.MOSS_SOCKET_TABLE) : -1;
  delete env.MOSS_SOCKET_TABLE;
  // Both descriptors arrive through the spawn's stdio list, so neither is close-on-exec: made so here, so nothing this program starts (the worker's bubblewrap) inherits the engine's channels.
  for (const fd of [tableFd, notesFd]) if (fd >= 0) lib.fcntl(fd, 2 /* F_SETFD */, 1 /* FD_CLOEXEC */);
  if (tableFd >= 0 && socketRoots.length > 0) { loadBoundSockets(recvAll(tableFd)); setTableChannel(tableFd); }
  const req: SupervisorRequest = { argv: [bwrap, ...args], env, seccompFd: 3, extraFds, shared, sockets: socketRoots.length > 0 };
  worker.postMessage(req);
  // Wait for the worker to install (or give up): it signals before spawning anything that could trap.
  const started = Date.now();
  while (Atomics.load(flag, 0) === SupervisorState.Waiting && Date.now() - started < 10_000) await Bun.sleep(10);
  const state = Atomics.load(flag, 0);
  if (state === SupervisorState.Unsupported || state === SupervisorState.Waiting) {
    try { worker.terminate(); } catch { /* gone */ }
    return closed(state === SupervisorState.Waiting ? "the 10 s install wait ran out" : "the filter install was refused");
  }
  const listener = Atomics.load(flag, 2);
  reportReady(readySpec);
  try {
    await supervise(lib, listener, unsafe, () => Atomics.load(flag, 0) === SupervisorState.Done, held, socketRoots, notesFd);
  } finally {
    try { worker!.terminate(); } catch { /* gone */ }
  }
  return Atomics.load(flag, 1);
}

process.exit(await main());
