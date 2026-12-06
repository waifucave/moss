// The link's datagrams over an ssh TCP forward (the two-Mac check's default mode, `--via ssh`): the link sidecar speaks
// QUIC over UDP and ssh forwards only TCP, so each forward has a shim at each end. Every socket here is on loopback.
//
//   entry: a UDP socket on 127.0.0.1:<udp> that an engine dials as if it were the other engine; each datagram goes, framed,
//          over a TCP connection to 127.0.0.1:<tcp> (an ssh forward's near end). The TCP connection is made again on the
//          next datagram after it drops (the forward closed and opened again). Replies go back to whoever sent last.
//   exit:  a TCP listener on 127.0.0.1:<tcp> (an ssh forward's far end); each connection's frames go from ONE UDP socket
//          (the same source port across connections, so the engine sees one peer address) to 127.0.0.1:<udp>, the real
//          engine, and its replies go back on the newest connection.
//
// A frame is a 2-byte big-endian length and the datagram (a QUIC datagram is at most 65,527 bytes).
import { createSocket, type Socket as UdpSocket } from "node:dgram";
import { connect, createServer, type Server, type Socket } from "node:net";

/** Frames out of a TCP byte stream: each complete datagram, and the bytes left over. */
export function unframe(buf: Buffer): { frames: Buffer[]; rest: Buffer } {
  const frames: Buffer[] = [];
  let at = 0;
  while (buf.length - at >= 2) {
    const n = buf.readUInt16BE(at);
    if (buf.length - at - 2 < n) break;
    frames.push(buf.subarray(at + 2, at + 2 + n));
    at += 2 + n;
  }
  return { frames, rest: buf.subarray(at) };
}

export function frame(d: Buffer): Buffer {
  const h = Buffer.alloc(2);
  h.writeUInt16BE(d.length);
  return Buffer.concat([h, d]);
}

export interface Shim { close(): void; readonly port: number }

const LOOPBACK = "127.0.0.1";
const portOk = (p: number) => Number.isInteger(p) && p > 1023 && p < 65536;

/** The entry end: UDP on 127.0.0.1:`udp`, framed over TCP to 127.0.0.1:`tcp`. Resolves once the UDP socket is bound. */
export function entry(udp: number, tcp: number): Promise<Shim> {
  if (!portOk(udp) || !portOk(tcp)) return Promise.reject(new Error("entry: ports must be 1024-65535"));
  const sock: UdpSocket = createSocket("udp4");
  let conn: Socket | undefined;
  let rest = Buffer.alloc(0);
  let peer: { address: string; port: number } | undefined;
  let closed = false;
  const link = (): Socket => {
    if (conn !== undefined && !conn.destroyed) return conn;
    rest = Buffer.alloc(0);
    const c = connect({ host: LOOPBACK, port: tcp });
    c.setNoDelay(true);
    c.on("data", (b: Buffer) => {
      const u = unframe(Buffer.concat([rest, b]));
      rest = Buffer.from(u.rest);
      if (peer !== undefined) for (const f of u.frames) sock.send(f, peer.port, peer.address);
    });
    c.on("error", () => {});
    c.on("close", () => { if (conn === c) conn = undefined; });
    conn = c;
    return c;
  };
  sock.on("message", (msg, rinfo) => {
    if (closed || rinfo.address !== LOOPBACK) return;
    peer = { address: rinfo.address, port: rinfo.port };
    link().write(frame(msg));
  });
  return new Promise((resolve, reject) => {
    sock.once("error", reject);
    sock.bind(udp, LOOPBACK, () => resolve({ port: udp, close: () => { closed = true; conn?.destroy(); sock.close(); } }));
  });
}

/** The exit end: TCP on 127.0.0.1:`tcp`, each frame sent as a datagram to 127.0.0.1:`udp` from one UDP socket. */
export function exit(tcp: number, udp: number): Promise<Shim> {
  if (!portOk(udp) || !portOk(tcp)) return Promise.reject(new Error("exit: ports must be 1024-65535"));
  const sock: UdpSocket = createSocket("udp4");
  let newest: Socket | undefined;
  const conns = new Set<Socket>();
  sock.on("message", (msg, rinfo) => {
    if (rinfo.address !== LOOPBACK || rinfo.port !== udp) return;
    if (newest !== undefined && !newest.destroyed) newest.write(frame(msg));
  });
  const server: Server = createServer((c) => {
    c.setNoDelay(true);
    conns.add(c);
    newest = c;
    let rest = Buffer.alloc(0);
    c.on("data", (b: Buffer) => {
      const u = unframe(Buffer.concat([rest, b]));
      rest = Buffer.from(u.rest);
      for (const f of u.frames) sock.send(f, udp, LOOPBACK);
    });
    c.on("error", () => {});
    c.on("close", () => { conns.delete(c); if (newest === c) newest = undefined; });
  });
  return new Promise((resolve, reject) => {
    sock.once("error", reject);
    sock.bind(0, LOOPBACK, () => {
      server.once("error", reject);
      server.listen(tcp, LOOPBACK, () => resolve({ port: tcp, close: () => { for (const c of conns) c.destroy(); server.close(); sock.close(); } }));
    });
  });
}

/** A plain loopback TCP relay, 127.0.0.1:`from` to 127.0.0.1:`to`: the dry run's stand-in for one ssh forward, which the
 *  lost-link check closes (every connection through it cut) and opens again. */
export function tcpRelay(from: number, to: number): Promise<Shim> {
  const conns = new Set<Socket>();
  const server = createServer((a) => {
    const b = connect({ host: LOOPBACK, port: to });
    conns.add(a); conns.add(b);
    a.pipe(b); b.pipe(a);
    const end = () => { a.destroy(); b.destroy(); conns.delete(a); conns.delete(b); };
    a.on("error", end); b.on("error", end); a.on("close", end); b.on("close", end);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(from, LOOPBACK, () => resolve({ port: from, close: () => { for (const c of conns) c.destroy(); server.close(); } }));
  });
}
