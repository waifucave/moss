// A command's own Unix sockets inside the AGENT RUNTIME's sandbox (a bot's Bash and background commands, MOSS Code's agent, a coding session): the settings
// the host adds to the runtime's sandbox so its seccomp filter stops refusing every Unix socket (clover-sdk `SandboxSettings.launcher`, `unixSockets: "host"`)
// and our inner shim decides `bind` and `connect` by the resolved path, allowed only inside the session's own folders (the scratch folder). On macOS the same
// folders would go to the Seatbelt profile as `unixSocketRoots`; they do not yet (see below). Anywhere the supervisor can't run (the older mode, another architecture) the runtime keeps its
// blanket refusal and nothing is added. Never silent: the runtime reports which mode a run had (`RunCommandResult.launcher`).
import type { Os } from "@waifucave/moss-protocol";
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

/** A runtime session's drawn sandbox settings with its own Unix sockets added: the stage and the folders `runtimeSocketSettings` gives, but only for the `roots` the settings already let the
 *  session WRITE (a socket folder the sandbox can't write is no use, and this never widens a write root). The settings come back unchanged when none qualifies. */
export function withOwnSockets<T extends { filesystem?: { allowWrite?: readonly string[] } }>(settings: T, o: RuntimeSocketOptions): T {
  const writable = settings.filesystem?.allowWrite ?? [];
  const under = (root: string, folder: string): boolean => root === folder || root.startsWith(folder.endsWith("/") ? folder : `${folder}/`);
  const roots = o.roots.filter((r) => writable.some((w) => under(r, w)));
  if (roots.length === 0) return settings;
  return { ...settings, ...runtimeSocketSettings({ ...o, roots }) };
}
