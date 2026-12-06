// The seccomp filter MOSS's Linux fences load into bubblewrap (`--seccomp <fd>`), one copy for all of them: the
// command fence (`linux-bwrap.ts`, through `fenced-process.ts`) and, with C-M3 item 4 (#282), the link sidecar, which
// keeps the host network for QUIC and so can't take `--unshare-net`.

/** The seccomp filter (classic BPF, `struct sock_filter[]`): `socket(AF_UNIX, …)` and `io_uring_setup` fail with EPERM,
 *  and so does every call of another architecture (a 32-bit binary's) or with the x32 bit (>= 0x40000000, which
 *  would otherwise reuse another number under the same audit), so no Unix socket on the disk can be reached.
 *  `socketpair(AF_UNIX, …)` is an ALLOW-LIST in both modes (a stream or a seqpacket pair; everything else EPERM, SOCK_RAW included, which the kernel turns into a datagram socket): it hands back a datagram socket, and a datagram can be
 *  sent to a path with `sendto` and no `connect`, so a command could reach any datagram socket its user may write
 *  (the journal's `/dev/log`, a service's notify socket) without a `socket(AF_UNIX)` call. Stream and seqpacket pairs stay.
 *  Null where the architecture isn't one MOSS ships for.
 *
 *  With `supervised` (the command fence where the user-notification supervisor decides `bind` and `connect` on Unix
 *  sockets, `linux-supervisor.ts`): `socket(AF_UNIX, SOCK_STREAM or SOCK_SEQPACKET)` is let through, and still not a
 *  datagram socket, since a datagram can be sent to a path with `sendto` or `sendmsg` and no `connect` at all (nothing the
 *  supervisor sees); `socketpair(AF_UNIX, SOCK_DGRAM)` gets the same refusal, as it hands back a datagram socket that
 *  can be sent to a path too. `socketpair` for a stream or a seqpacket pair stays (no path in it). Every other refusal
 *  above stays. */
export function unixSocketFilter(arch: string = process.arch, o: { supervised?: boolean } = {}): Buffer | null {
  const t = arch === "x64" ? { audit: 0xc000003e, socket: 41, socketpair: 53 } : arch === "arm64" ? { audit: 0xc00000b7, socket: 198, socketpair: 199 } : null;
  if (t === null) return null;
  const LD = 0x20, JEQ = 0x15, JGE = 0x35, RET = 0x06, AND = 0x54, ALLOW = 0x7fff0000, EPERM = 0x00050001, IO_URING_SETUP = 425, AF_UNIX = 1, X32 = 0x40000000;
  const SOCK_STREAM = 1, SOCK_DGRAM = 2, SOCK_SEQPACKET = 5, TYPE_MASK = 0xf; // the low nibble of `type`: SOCK_NONBLOCK and SOCK_CLOEXEC are above it
  const prog: [number, number, number, number][] = [];
  const at: Record<string, number> = {};
  // Jumps are written as labels, resolved below to the kernel's relative offsets (0 = the next instruction).
  const jumps: { i: number; jt: string | number; jf: string | number }[] = [];
  const emit = (code: number, jt: string | number, jf: string | number, k: number): void => {
    jumps.push({ i: prog.length, jt, jf });
    prog.push([code, 0, 0, k]);
  };
  const label = (name: string): void => { at[name] = prog.length; };
  if (o.supervised !== true) {
    emit(LD, 0, 0, 4); //                      the architecture
    emit(JEQ, 0, "deny", t.audit); //          another one: EPERM
    emit(LD, 0, 0, 0); //                      the call
    emit(JGE, "deny", 0, X32); //              x32 numbers: EPERM
    emit(JEQ, "deny", 0, IO_URING_SETUP); //   EPERM
    emit(JEQ, 0, "sock", t.socket); //         not socket(): on to socketpair()
    emit(LD, 0, 0, 16); //                     its first argument, the domain (low 32 bits)
    emit(JEQ, "deny", "sock", AF_UNIX); //     AF_UNIX: EPERM, else on to socketpair() (never reached for a socket())
  } else {
    emit(LD, 0, 0, 4);
    emit(JEQ, 0, "deny", t.audit);
    emit(LD, 0, 0, 0);
    emit(JGE, "deny", 0, X32);
    emit(JEQ, "deny", 0, IO_URING_SETUP);
    emit(JEQ, 0, "sock", t.socket);
    emit(LD, 0, 0, 16); //                     socket(): the domain
    emit(JEQ, 0, "allow", AF_UNIX); //         not AF_UNIX: allow
    emit(LD, 0, 0, 24); //                     the type, its low nibble
    emit(AND, 0, 0, TYPE_MASK);
    emit(JEQ, "allow", 0, SOCK_STREAM);
    emit(JEQ, "allow", "deny", SOCK_SEQPACKET); // a stream or a seqpacket socket; anything else (a datagram) EPERM
  }
  label("sock");
  emit(LD, 0, 0, 0); //                      the call again (the accumulator may hold an argument)
  emit(JEQ, 0, "allow", t.socketpair); //    not socketpair() either: allow
  emit(LD, 0, 0, 16); //                     socketpair(): the domain
  emit(JEQ, 0, "allow", AF_UNIX);
  emit(LD, 0, 0, 24); //                     the type, its low nibble
  emit(AND, 0, 0, TYPE_MASK);
  emit(JEQ, "allow", 0, SOCK_STREAM);
  emit(JEQ, "allow", "deny", SOCK_SEQPACKET); // an ALLOW-LIST: a stream or a seqpacket pair; a datagram, a raw one (the kernel makes SOCK_RAW on AF_UNIX a datagram socket) or any other EPERM
  label("allow"); emit(RET, 0, 0, ALLOW);
  label("deny"); emit(RET, 0, 0, EPERM);
  for (const j of jumps) {
    const off = (x: string | number): number => (typeof x === "number" ? x : at[x]! - (j.i + 1));
    prog[j.i]![1] = off(j.jt);
    prog[j.i]![2] = off(j.jf);
  }
  const b = Buffer.alloc(prog.length * 8);
  prog.forEach(([code, jt, jf, k], i) => { b.writeUInt16LE(code, i * 8); b.writeUInt8(jt, i * 8 + 2); b.writeUInt8(jf, i * 8 + 3); b.writeUInt32LE(k >>> 0, i * 8 + 4); });
  return b;
}
