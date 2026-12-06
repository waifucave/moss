// `moss-core __ffi-probe`: bun:ffi inside the compiled daemon, on each OS it ships for. The agents' bridge checks a
// connecting process's pid with getsockopt through bun:ffi (K-M1), as the Keychain and Cowork's descriptor channel
// do on macOS. This asks the C library (kernel32 on Windows) for this process's pid and compares it with
// `process.pid`. It touches no home, no Keychain and no daemon; `build:daemon --smoke` runs it on every CI machine.
import { closeSync, fstatSync, mkdtempSync, openSync, readFileSync, readlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dlopen, FFIType } from "bun:ffi";
import { peerPidOf } from "../../core/src/agents/bridge/peer";
import { nullOver, ownerUserNamespace } from "../../core/src/fence/session-network";

/** The library and the call that answer this process's pid, per OS; undefined where the daemon doesn't ship. */
export function ffiPidCall(platform: NodeJS.Platform): { lib: string; symbol: string } | undefined {
  if (platform === "darwin") return { lib: "libSystem.B.dylib", symbol: "getpid" };
  if (platform === "linux") return { lib: "libc.so.6", symbol: "getpid" };
  if (platform === "win32") return { lib: "kernel32.dll", symbol: "GetCurrentProcessId" };
  return undefined;
}

export function runFfiProbe(platform: NodeJS.Platform = process.platform): { ok: boolean; line: string } {
  const call = ffiPidCall(platform);
  if (call === undefined) return { ok: false, line: `ffi: FAILED (no C library known for ${platform})` };
  try {
    const lib = dlopen(call.lib, { [call.symbol]: { args: [], returns: platform === "win32" ? FFIType.u32 : FFIType.i32 } });
    const pid = Number((lib.symbols[call.symbol] as () => number)());
    lib.close();
    return pid === process.pid
      ? { ok: true, line: `ffi: ok (${call.lib} ${call.symbol}() = ${pid}, this process)` }
      : { ok: false, line: `ffi: FAILED (${call.lib} ${call.symbol}() = ${pid}, but this process is ${process.pid})` };
  } catch (error) {
    return { ok: false, line: `ffi: FAILED (${call.lib}: ${(error as Error).message})` };
  }
}

/**
 * The bridge's own check (K-M1, `peerPidOf`): who is on the other end of a Unix socket, from the kernel. This process
 * connects to a socket of its own, so the answer must be its pid on macOS and Linux. Windows has no such answer
 * (lane C's job-object check takes its place there), and the probe says so.
 */
export async function runPeerPidProbe(platform: NodeJS.Platform = process.platform): Promise<{ ok: boolean; line: string }> {
  if (platform === "win32") return { ok: peerPidOf(0) === null, line: "peer-pid: none on Windows (lane C's job-object check), as expected" };
  const dir = mkdtempSync(join(tmpdir(), "moss-peer-pid-"));
  const path = join(dir, "s");
  let seen: number | null | undefined;
  const server = Bun.listen({ unix: path, socket: { open: (s) => { seen = peerPidOf((s as unknown as { fd: number }).fd); }, data() {} } });
  try {
    const client = await Bun.connect({ unix: path, socket: { data() {} } });
    for (let i = 0; i < 200 && seen === undefined; i++) await Bun.sleep(10);
    client.end();
    if (seen === process.pid) return { ok: true, line: `peer-pid: ok (getsockopt on a socket to itself = ${seen}, this process)` };
    return { ok: false, line: `peer-pid: FAILED (getsockopt gave ${seen === undefined ? "no answer" : String(seen)}, but this process is ${process.pid})` };
  } finally {
    server.stop(true);
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Linux: the call a session's private network namespace is joined with (`fence/session-network.ts`): `ioctl(netFd, NS_GET_USERNS)` through
 * bun:ffi gives the user namespace that owns a network namespace. This asks it for this process's own network namespace, so the answer
 * must be a descriptor of a user namespace (a different number from the network namespace's own inode). It runs in the compiled binary on
 * linux-x64 and linux-arm64 (`build:daemon --smoke`). Other systems have no such namespace and say so.
 */
export function runNsOwnerProbe(platform: NodeJS.Platform = process.platform): { ok: boolean; line: string } {
  if (platform !== "linux") return { ok: true, line: `ns-owner: none on ${platform} (Linux's network namespaces only), as expected` };
  let net: number | undefined, owner: number | undefined;
  try {
    net = openSync("/proc/self/ns/net", "r");
    owner = ownerUserNamespace(net);
    const ino = fstatSync(owner).ino;
    const own = readlinkSync("/proc/self/ns/user");
    return { ok: true, line: `ns-owner: ok (ioctl NS_GET_USERNS on this process's network namespace gave a user namespace, inode ${ino}; this process is in ${own})` };
  } catch (error) {
    return { ok: false, line: `ns-owner: FAILED (${(error as Error).message})` };
  } finally {
    for (const fd of [owner, net]) if (fd !== undefined) { try { closeSync(fd); } catch { /* closed */ } }
  }
}

/**
 * Linux: the call that keeps a stopped namespace's descriptor numbers taken (`fence/session-network.ts`'s quarantine): `dup3(nul, fd, O_CLOEXEC)` through bun:ffi.
 * This opens two `/dev/null` descriptors, takes them over with `/dev/null` again, and checks that each is still open, is a character device and is close-on-exec
 * (`/proc/self/fdinfo/<n>`'s `flags` has O_CLOEXEC, 02000000). It runs in the compiled binary on linux-x64 and linux-arm64 (`build:daemon --smoke`).
 */
export function runNsParkProbe(platform: NodeJS.Platform = process.platform): { ok: boolean; line: string } {
  if (platform !== "linux") return { ok: true, line: `ns-park: none on ${platform} (Linux's quarantine only), as expected` };
  const fds: number[] = [];
  try {
    for (let i = 0; i < 2; i++) fds.push(openSync("/dev/null", "r"));
    if (!nullOver(fds)) return { ok: false, line: "ns-park: FAILED (dup3 could not be called)" };
    for (const fd of fds) {
      const st = fstatSync(fd);
      const flags = /flags:\s*(\d+)/.exec(readFileSync(`/proc/self/fdinfo/${fd}`, "utf8"))?.[1];
      if ((st.mode & 0o170000) !== 0o020000) return { ok: false, line: `ns-park: FAILED (descriptor ${fd} is not /dev/null)` };
      if (flags === undefined || (parseInt(flags, 8) & 0o2000000) === 0) return { ok: false, line: `ns-park: FAILED (descriptor ${fd} is not close-on-exec)` };
    }
    return { ok: true, line: `ns-park: ok (dup3 took descriptors ${fds.join(",")} over with /dev/null, close-on-exec)` };
  } catch (error) {
    return { ok: false, line: `ns-park: FAILED (${(error as Error).message})` };
  } finally {
    for (const fd of fds) { try { closeSync(fd); } catch { /* closed */ } }
  }
}
