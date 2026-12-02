// Linux: ONE private network namespace per bot SESSION, for its shell commands' loopback (the owner's decision of 2 December 2026:
// local ports are open to every bot's commands, no card, no setting). The runtime makes a network namespace for each command, so
// a server one command started could not be reached by the next. This holds one for the session instead:
//   * a holder: one bubblewrap with its own user and network namespaces (`--unshare-user --unshare-net`: bubblewrap brings `lo`
//     up in it, and there is no other interface), running a shell that writes its own pid and waits. The holder lives as long
//     as the session's driver (`--die-with-parent` ends it with the engine);
//   * descriptors of the holder's network namespace and of the user namespace that OWNS it (the kernel's NS_GET_USERNS: bubblewrap's
//     shell is one user namespace below the owner, and joining a network namespace needs rights in its owner), kept open for the
//     session, so the namespaces outlive the holder's process and no pid can be reused under them;
//   * the settings the session's runtime gets: an OUTER launcher stage (`nsenter` joins the two namespaces before bubblewrap) and
//     `launcher.networkNamespace: "joined"`, which makes the runtime leave out its own `--unshare-net` and refuse any command
//     whose shell is not in a namespace other than the engine's with `lo` alone (agent runtime, `joinedNetworkCheck`).
// Nothing of the person's is in that namespace: it has loopback and nothing else, so a command reaches the servers of its own
// session and none of the host's (a model server, a database on the person's localhost: see docs/local-ports.md for the way to
// them), and nothing leaves the machine from it. A system without bubblewrap, `nsenter` or user namespaces gets nothing here
// (`undefined`), and its commands keep a namespace each, as before.
import { dlopen, FFIType } from "bun:ffi";
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, readlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** What a session's runtime is given: its `sandbox.launcher`. */
export interface SessionLauncher {
  readonly outer: readonly [{ readonly argv: readonly string[]; readonly fds: readonly number[] }];
  readonly bwrap: string;
  readonly networkNamespace: "joined";
}

/** One live holder: the launcher, and what ends it. */
export interface SessionNetwork {
  readonly launcher: SessionLauncher;
  /** The two namespaces' names, `net:[…]`, for logs and tests. */
  readonly namespace: string;
  stop(): void;
}

/** A holder's process, as the pieces below need it (a test passes its own). */
export interface HolderProcess {
  /** Resolves with the holder's pid once its shell has written it, or rejects with why it could not start. */
  ready(): Promise<number>;
  kill(): void;
}

export interface SessionNetworksOptions {
  /** bubblewrap's path, as the runtime finds it (`launcherBwrapPath()`), or undefined when there is none. */
  bwrap: string | undefined;
  /** `nsenter`'s path, or undefined; the default looks in the system's folders. */
  nsenter?: string | undefined;
  log?: (line: string) => void;
  /** Tests: start the holder. */
  startHolder?: (bwrap: string, dir: string) => HolderProcess;
  /** Tests: the namespaces of a pid, as descriptors. */
  openNamespaces?: (pid: number) => { user: number; net: number; name: string };
  readyTimeoutMs?: number;
}

const NSENTER_PLACES = ["/usr/bin/nsenter", "/bin/nsenter"] as const;

/** The holder: the shell writes its pid to `ready` (renamed into place, so a half-written file is never read). */
function realHolder(bwrap: string, dir: string, timeoutMs: number): HolderProcess {
  const script = `echo $$ > "${dir}/pid.tmp" && mv "${dir}/pid.tmp" "${dir}/ready" && exec /bin/sleep 2147483647`;
  const child = spawn(bwrap, ["--die-with-parent", "--unshare-user", "--unshare-net", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--bind", dir, dir, "--", "/bin/sh", "-c", script], { stdio: ["ignore", "ignore", "pipe"] });
  let stderr = "";
  child.stderr?.on("data", (d: Buffer) => { if (stderr.length < 4096) stderr += d.toString("utf8"); });
  return {
    async ready() {
      const t0 = Date.now();
      while (Date.now() - t0 < timeoutMs) {
        if (existsSync(join(dir, "ready"))) {
          const pid = Number(readFileSync(join(dir, "ready"), "utf8").trim());
          if (Number.isInteger(pid) && pid > 0) return pid;
        }
        if (child.exitCode !== null || child.signalCode !== null) throw new Error(`the holder ended before it was ready${stderr.trim() === "" ? "" : `: ${stderr.trim().split("\n")[0]}`}`);
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error("the holder was not ready in time");
    },
    kill() { try { child.kill("SIGKILL"); } catch { /* it ended */ } },
  };
}

/** The user namespace that OWNS a network namespace, as a new descriptor (`ioctl(fd, NS_GET_USERNS)`): joining a network namespace needs
 *  CAP_SYS_ADMIN in its owner, and bubblewrap's shell runs one nested user namespace below the owner, so the shell's own is no use. */
function ownerUserNamespace(netFd: number): number {
  let lib: { symbols: { ioctl(fd: number, request: bigint, arg: number): number } } | undefined;
  for (const name of ["libc.so.6", "libc.musl-x86_64.so.1", "libc.musl-aarch64.so.1"]) {
    try { lib = dlopen(name, { ioctl: { args: [FFIType.i32, FFIType.u64, FFIType.i32], returns: FFIType.i32 } }); break; } catch { /* the next name */ }
  }
  if (lib === undefined) throw new Error("no libc to ask the kernel for a namespace's owner");
  const fd = lib.symbols.ioctl(netFd, 0xb701n, 0);
  if (fd < 0) throw new Error("the kernel gave no owner for the holder's network namespace");
  return fd;
}

function realNamespaces(pid: number): { user: number; net: number; name: string } {
  const net = openSync(`/proc/${pid}/ns/net`, "r");
  try {
    return { user: ownerUserNamespace(net), net, name: readlinkSync(`/proc/${pid}/ns/net`) };
  } catch (e) { closeSync(net); throw e; }
}

/** The sessions' namespaces, one each, made at the session's first open and ended with it. */
export class SessionNetworks {
  readonly #o: SessionNetworksOptions;
  readonly #held = new Map<string, Promise<SessionNetwork | undefined>>();
  #said = false;

  constructor(o: SessionNetworksOptions) { this.#o = o; }

  /** Whether this computer can hold one (Linux, with bubblewrap and `nsenter`). */
  get available(): boolean {
    return this.#o.bwrap !== undefined && this.#nsenter() !== undefined && (this.#o.startHolder !== undefined || process.platform === "linux");
  }

  #nsenter(): string | undefined {
    if ("nsenter" in this.#o) return this.#o.nsenter;
    return NSENTER_PLACES.find((p) => existsSync(p));
  }

  /** The session's namespace, made now if it has none; undefined (said once) when this computer can't. A failure is not kept: the next
   *  open tries again. */
  open(session: string): Promise<SessionNetwork | undefined> {
    const held = this.#held.get(session);
    if (held !== undefined) return held;
    const made = this.#make().then((net) => {
      if (net === undefined) this.#held.delete(session);
      return net;
    }, () => { this.#held.delete(session); return undefined; });
    this.#held.set(session, made);
    return made;
  }

  /** Ends the session's namespace: its descriptors close, its holder is killed. A command still running in it keeps it until it ends. */
  close(session: string): void {
    const held = this.#held.get(session);
    this.#held.delete(session);
    void held?.then((n) => n?.stop(), () => undefined);
  }

  /** Every session's, at the engine's end. */
  closeAll(): void { for (const s of [...this.#held.keys()]) this.close(s); }

  async #make(): Promise<SessionNetwork | undefined> {
    const bwrap = this.#o.bwrap, nsenter = this.#nsenter();
    const say = (line: string): void => { if (!this.#said) { this.#said = true; this.#o.log?.(`[local-ports] ${line}`); } };
    if (bwrap === undefined) { say("no bubblewrap here: each command keeps a network namespace of its own"); return undefined; }
    if (nsenter === undefined) { say("no nsenter here: each command keeps a network namespace of its own"); return undefined; }
    const dir = mkdtempSync(join(tmpdir(), "moss-netns-"));
    const holder = (this.#o.startHolder ?? ((b, d) => realHolder(b, d, this.#o.readyTimeoutMs ?? 15_000)))(bwrap, dir);
    try {
      const pid = await holder.ready();
      const ns = (this.#o.openNamespaces ?? realNamespaces)(pid);
      let stopped = false;
      return {
        namespace: ns.name,
        launcher: { outer: [{ argv: [nsenter, "--user=/proc/self/fd/{fd:0}", "--net=/proc/self/fd/{fd:1}", "--preserve-credentials"], fds: [ns.user, ns.net] }], bwrap, networkNamespace: "joined" },
        stop: () => {
          if (stopped) return;
          stopped = true;
          for (const fd of [ns.user, ns.net]) { try { closeSync(fd); } catch { /* closed */ } }
          holder.kill();
          try { rmSync(dir, { recursive: true, force: true }); } catch { /* gone */ }
        },
      };
    } catch (e) {
      holder.kill();
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* gone */ }
      say(`a private network namespace could not be made (${e instanceof Error ? e.message : String(e)}): each command keeps a network namespace of its own`);
      return undefined;
    }
  }
}
