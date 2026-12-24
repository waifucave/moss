// A command's own Unix sockets inside the AGENT RUNTIME's sandbox (a bot's Bash and background commands, MOSS Code's agent, a coding session): the settings
// the host adds to the runtime's sandbox so its seccomp filter stops refusing every Unix socket (clover-sdk `SandboxSettings.launcher`, `unixSockets: "host"`)
// and our inner shim decides `bind` and `connect` by the resolved path, allowed only inside the session's own folders (the scratch folder). On macOS the same
// folders would go to the Seatbelt profile as `unixSocketRoots`; they do not yet (see below). Anywhere the supervisor can't run (the older mode, another architecture) the runtime keeps its
// blanket refusal and nothing is added. Never silent: the runtime reports which mode a run had (`RunCommandResult.launcher`).
import { dirname } from "node:path";
import type { Os } from "@waifucave/moss-protocol";
import { tempProjectKeyFor } from "../runtime-sdk/project-keys";
import { sessionTempDir } from "@waifucave/clover-agent-runtime";
import { hostOsOf } from "../runtime-sdk/turn-loop/home-deny";
import { inCompiledBinary, SHIM_ARG } from "./linux-fence-args";
import { probeSandboxMode, supervisorArch } from "./linux-supervisor";

export interface RuntimeSocketOptions {
  os: Os;
  /** The folders the command's own sockets may live in (its session's scratch folder). Absolute and without `..`. */
  roots: readonly string[];
  /** Test seams. */
  shimArgv?: readonly string[];
  namesMode?: boolean;
  arch?: "x64" | "arm64" | null;
}

const clean = (p: string): boolean => p.startsWith("/") && !p.includes("\0") && p.split("/").every((x) => x !== ".." && x !== ".") && p !== "/";

/** The program that is the inner shim: moss-core's own subcommand in a compiled install, this checkout's file under bun in a dev run. */
export function innerShimProgram(): string[] {
  return inCompiledBinary() ? [process.execPath, SHIM_ARG] : [process.execPath, new URL("./linux-sandbox-shim.ts", import.meta.url).pathname];
}

/** What the inner shim is read from, for a sandbox that hides the folder MOSS lies in (it starts inside the sandbox): the engine's own file, and
 *  in a dev run the checkout's sources beside it. */
export function innerShimPlaces(): string[] {
  return inCompiledBinary() ? [process.execPath] : [process.execPath, dirname(import.meta.dir)];
}

/** What to add to a runtime session's sandbox settings for its own Unix sockets, or `{}`. */
export function runtimeSocketSettings(o: RuntimeSocketOptions): Record<string, unknown> {
  const roots = [...new Set(o.roots.filter(clean))];
  if (roots.length === 0) return {};
  // macOS: NONE, for now. Seatbelt judges a socket by the path of its own vnode, and a rename updates that path, so a command whose write roots hold another program's socket (or the folder
  // above it) can MOVE it into a socket root and connect (measured: 300 of 300; gpg-agent, Docker, 1Password and Secretive sockets sit where a home-writable shell can move them). Until that is
  // read and ruled on, MOSS passes no `unixSocketRoots`; the runtime keeps its blanket refusal of Unix sockets there.
  if (o.os === "macos") return {};
  if (o.os !== "linux") return {};
  if ((o.arch === undefined ? supervisorArch() : o.arch) === null) return {};
  if ((o.namesMode ?? probeSandboxMode().mode === "names") !== true) return {};
  const program = o.shimArgv ?? innerShimProgram();
  return {
    launcher: {
      inner: [{ argv: [...program, "--inner", "--roots", JSON.stringify(roots), "--ready-fd", "{ready}"], ready: true }],
      unixSockets: "host",
    },
  };
}

interface LauncherShape { outer?: readonly unknown[]; inner?: readonly { argv?: readonly string[] }[]; unixSockets?: string }

/** Whether a launcher stage is OUR inner socket shim (so a second call adds nothing). */
const isSocketStage = (stage: { argv?: readonly string[] }): boolean => (stage.argv ?? []).includes("--inner") && (stage.argv ?? []).includes("--roots");

/** A runtime session's drawn sandbox settings with its own Unix sockets added: the stage and the folders `runtimeSocketSettings` gives, but only for the `roots` the settings already let the
 *  session WRITE (a socket folder the sandbox can't write is no use, and this never widens a write root), plus `alwaysWritable`: folders the RUNTIME itself always grants the command as write
 *  roots and the host knows by name (the session's temp folder, `sessionTempDir(..).root`); a root named there counts as writable, and nothing else does. The settings come back unchanged when
 *  none qualifies.
 *
 *  A `launcher` the settings already carry is MERGED: its `outer` stages stay, our stage is appended to its `inner` stages (once), and `unixSockets` is "host". One that asks for something this can't
 *  sit beside (`unixSockets` other than "host") is REFUSED with a reason, never replaced. */
export function withOwnSockets<T extends { filesystem?: { allowWrite?: readonly string[] }; launcher?: unknown }>(settings: T, o: RuntimeSocketOptions & { alwaysWritable?: readonly string[] }): T {
  const writable = settings.filesystem?.allowWrite ?? [];
  const under = (root: string, folder: string): boolean => root === folder || root.startsWith(folder.endsWith("/") ? folder : `${folder}/`);
  const always = o.alwaysWritable ?? [];
  const roots = o.roots.filter((r) => always.includes(r) || writable.some((w) => under(r, w)));
  if (roots.length === 0) return settings;
  const added = runtimeSocketSettings({ ...o, roots }) as { launcher?: { inner: { argv: string[]; ready: boolean }[]; unixSockets: string } };
  if (added.launcher === undefined) return settings;
  const have = settings.launcher as LauncherShape | undefined;
  if (have === undefined) return { ...settings, launcher: added.launcher };
  if (have.unixSockets !== undefined && have.unixSockets !== "host") throw new Error(`this session's sandbox already has a launcher with unixSockets "${have.unixSockets}", which can't sit beside the socket stage; the session was not started`);
  if ((have.inner ?? []).some(isSocketStage)) return settings;
  return { ...settings, launcher: { ...have, inner: [...(have.inner ?? []), ...added.launcher.inner], unixSockets: "host" } };
}

/** The runtime session's own temp folder (what it sets `TMPDIR` to, and always grants as a write root), named as the runtime names it: `sessionTempDir` of the session's START folder and id. Undefined when the id isn't
 *  known yet or isn't a safe path segment, or the folder can't be made. */
export function runtimeSessionTemp(o: { cwd: string; sessionId: string | undefined; brand?: unknown }): string | undefined {
  if (o.sessionId === undefined || !/^[A-Za-z0-9_.:-]{1,128}$/.test(o.sessionId) || o.sessionId.includes("..")) return undefined;
  try {
    return sessionTempDir({ tempProjectKey: tempProjectKeyFor(o.cwd, o.sessionId), backendUuid: o.sessionId, ...(o.brand !== undefined ? { brand: o.brand as never } : {}) }).root;
  } catch { return undefined; }
}

/** The sandbox a runtime query should run with: its drawn one plus its own Unix sockets in the given scratch folders and in the session's temp folder, and, when the session's temp folder is a root,
 *  `TMUX_TMPDIR` pointing at it. Why that can't widen anything: it is an environment variable naming a folder the command already owns (the runtime binds its session temp writable for every command, and
 *  sets `TMPDIR` to it); tmux's default socket folder is `/tmp/tmux-<uid>`, which the runtime's sandbox leaves read-only, so without it tmux can't start a server at all. The socket stage still decides each
 *  bind and connect by path: only a socket made inside a root, by this command, can be used. Linux only (no sockets elsewhere yet: macOS and Windows get nothing). Undefined when nothing changes. */
export function ownSocketSandbox(options: { sandbox?: unknown; cwd?: string; sessionId?: string; resume?: string; brand?: unknown; env?: Record<string, string | undefined> }, root: string, scratch: readonly string[]): { sandbox: never; env?: Record<string, string | undefined> } | undefined {
  const drawn = options.sandbox as { filesystem?: { allowWrite?: readonly string[] }; launcher?: unknown } | undefined;
  if (drawn === undefined) return undefined;
  const temp = runtimeSessionTemp({ cwd: options.cwd ?? root, sessionId: options.sessionId ?? options.resume, ...(options.brand !== undefined ? { brand: options.brand } : {}) });
  const roots = [...scratch, ...(temp === undefined ? [] : [temp])];
  const next = withOwnSockets(drawn, { os: hostOsOf(), roots, ...(temp === undefined ? {} : { alwaysWritable: [temp] }) });
  if (next === drawn) return undefined;
  return { sandbox: next as never, ...(temp !== undefined && hostOsOf() === "linux" ? { env: { ...(options.env ?? {}), TMUX_TMPDIR: temp } } : {}) };
}
