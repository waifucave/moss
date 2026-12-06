// A larger send buffer for each connection the engine takes on its local socket (macOS).
//
// macOS gives a local stream socket an 8 KiB send buffer (`net.local.stream.sendspace`), and Bun hands a socket more bytes
// only at a `drain`, one turn of the engine's loop each. A burst for the app (a plugin list, a registry reload's answers,
// a card) therefore went out about 8 KiB per turn: on a busy engine 1.5 MB to the app took 5 to 10 s (the acceptance
// run's outbound-queue lines: 1,800 drains for one backlog), and every ping, answer and card queued behind it, so the app
// looked silent (`has not answered app.ping`), its own calls timed out, and a card reached it 10 s late. With 1 MiB the same
// burst goes out in a few turns. The kernel's ceiling (`kern.ipc.maxsockbuf`, 8 MiB by default) is above it.
//
// Linux's default (about 200 KiB) and Windows' pipes are left as they are: their runs drained in a few turns.
import { ffiLib, ffiPtr } from "./ffi";

/** What each local connection's send buffer is set to on macOS. */
export const LOCAL_SEND_BUFFER_BYTES = 1024 * 1024;

const SOL_SOCKET = 0xffff;
const SO_SNDBUF = 0x1001;

function libSystem() {
  return ffiLib("darwin-sockbuf", "/usr/lib/libSystem.B.dylib", {
    setsockopt: { args: ["i32", "i32", "i32", "ptr", "u32"], returns: "i32" },
    getsockopt: { args: ["i32", "i32", "i32", "ptr", "ptr"], returns: "i32" },
  });
}

/** Sets the socket's send buffer to `bytes` on macOS; whether it was set. Elsewhere, or with no descriptor, nothing is done. */
export function widenSendBuffer(socket: unknown, bytes = LOCAL_SEND_BUFFER_BYTES, os: NodeJS.Platform = process.platform): boolean {
  if (os !== "darwin") return false;
  const fd = (socket as { fd?: unknown } | null)?.fd;
  if (typeof fd !== "number" || fd < 0) return false;
  const l = libSystem();
  if (l === null) return false;
  try { return l.setsockopt!(fd, SOL_SOCKET, SO_SNDBUF, ffiPtr(new Int32Array([bytes])), 4) === 0; } catch { return false; }
}

/** The socket's send buffer in bytes (macOS), or null. */
export function sendBufferOf(fd: number): number | null {
  const l = libSystem();
  if (l === null) return null;
  const out = new Int32Array(1), len = new Uint32Array([4]);
  try { return l.getsockopt!(fd, SOL_SOCKET, SO_SNDBUF, ffiPtr(out), ffiPtr(len)) === 0 ? out[0]! : null; } catch { return null; }
}
